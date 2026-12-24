//! The screen of an iOS game, through UIKit.
//!
//! UIKit only runs inside `UIApplicationMain`, which never returns, while the program that Perry makes from a game
//! loops in its own `main`. The entry point of the executable is therefore `periberri_ios_main` in `perry/`. It calls
//! `run_ios_app`, which starts UIKit, and UIKit calls the `main` of the game once there is a view to draw in. From then on `WindowHost::pump` runs the
//! run loop of UIKit inside that call.

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    ffi::{c_char, c_int},
    process,
    ptr::NonNull,
    time::Duration,
};

use objc2::{
    ClassType, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::{Retained, autoreleasepool},
    runtime::{AnyClass, AnyObject, NSObject, NSObjectProtocol},
    sel,
};
use objc2_core_foundation::{CFRunLoop, CFRunLoopRunResult, CGPoint, CGRect, CGSize, kCFRunLoopDefaultMode};
use objc2_foundation::{NSSet, NSString};
use objc2_quartz_core::CAMetalLayer;
use objc2_ui_kit::{
    UIApplication, UIApplicationDelegate, UIColor, UIControlEvents, UIEvent, UIKeyboardType, UIResponder, UIScene, UISceneConfiguration, UISceneConnectionOptions,
    UISceneDelegate, UISceneSession, UITextAutocapitalizationType, UITextAutocorrectionType, UITextField, UITextInput, UITextInputTraits, UITouch, UIView, UIViewController, UIWindow, UIWindowScene, UIWindowSceneDelegate,
};

use crate::{
    input::{FrameInputEvent, TextField, TouchPhase, WindowInput},
    letterbox::fit_aspect_ratio,
    window::{TitleBarState, WindowMetrics},
};

/// The `main` of the program that Perry made from the game.
pub type GameMain = extern "C" fn(argc: c_int, argv: *const *const c_char) -> c_int;

#[derive(Clone, Copy)]
struct Launch {
    main: GameMain,
    argc: c_int,
    argv: *const *const c_char,
}

/// How long to wait for the player to come back before looking again.
const BACKGROUND_WAIT_SECONDS: f64 = 1.0;

struct TouchChange {
    id: u32,
    phase: TouchPhase,
    x: f64,
    y: f64,
    pressure: f64,
}

/// What the UIKit callbacks leave for `WindowHost`. They run inside `pump`, which holds the `WindowHost`.
#[derive(Default)]
struct Shared {
    launch: Cell<Option<Launch>>,
    window: RefCell<Option<Retained<UIWindow>>>,
    view: RefCell<Option<Retained<GameView>>>,
    in_background: Cell<bool>,
    /// UIKit keeps one `UITouch` for as long as the finger stays down.
    touch_ids: RefCell<HashMap<NonNull<UITouch>, u32>>,
    next_touch_id: Cell<u32>,
    touch_changes: RefCell<Vec<TouchChange>>,
    /// What the keyboard of the screen typed.
    typed: RefCell<Vec<FrameInputEvent>>,
}

thread_local! {
    static SHARED: Shared = Shared::default();
}

define_class!(
    // SAFETY: `UIView` may be subclassed, and `GameView` does not implement `Drop`.
    #[unsafe(super(UIView, UIResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PeriBerriGameView"]
    struct GameView;

    impl GameView {
        #[unsafe(method(layerClass))]
        fn layer_class() -> &'static AnyClass {
            CAMetalLayer::class()
        }

        #[unsafe(method(touchesBegan:withEvent:))]
        fn touches_began(&self, touches: &NSSet<UITouch>, _: Option<&UIEvent>) {
            self.record_touches(touches, TouchPhase::Began);
        }

        #[unsafe(method(touchesMoved:withEvent:))]
        fn touches_moved(&self, touches: &NSSet<UITouch>, _: Option<&UIEvent>) {
            self.record_touches(touches, TouchPhase::Moved);
        }

        #[unsafe(method(touchesEnded:withEvent:))]
        fn touches_ended(&self, touches: &NSSet<UITouch>, _: Option<&UIEvent>) {
            self.record_touches(touches, TouchPhase::Ended);
        }

        #[unsafe(method(touchesCancelled:withEvent:))]
        fn touches_cancelled(&self, touches: &NSSet<UITouch>, _: Option<&UIEvent>) {
            self.record_touches(touches, TouchPhase::Cancelled);
        }
    }
);

impl GameView {
    fn new(frame: CGRect, mtm: MainThreadMarker) -> Retained<Self> {
        // SAFETY: `initWithFrame:` is the designated initializer of `UIView`.
        unsafe { msg_send![Self::alloc(mtm), initWithFrame: frame] }
    }

    fn record_touches(&self, touches: &NSSet<UITouch>, phase: TouchPhase) {
        SHARED.with(|shared| {
            let mut ids = shared.touch_ids.borrow_mut();
            for touch in touches {
                let key = NonNull::from(&*touch);
                let id = *ids.entry(key).or_insert_with(|| shared.next_touch_id.replace(shared.next_touch_id.get() + 1));
                if matches!(phase, TouchPhase::Ended | TouchPhase::Cancelled) {
                    ids.remove(&key);
                }
                let at = touch.locationInView(Some(self));
                // A screen that does not measure force reports no maximum either.
                let full = touch.maximumPossibleForce();
                let pressure = if full > 0.0 { touch.force() / full } else { 1.0 };
                shared.touch_changes.borrow_mut().push(TouchChange { id, phase, x: at.x, y: at.y, pressure });
            }
        });
    }
}

define_class!(
    // SAFETY: `UITextField` may be subclassed, and `HiddenTextField` does not implement `Drop`.
    /// What the keyboard and the IME type into. It is unseen, since the game draws its text field itself, and passes its
    /// text on at once, so that it is empty but for a composition.
    #[unsafe(super(UITextField, UIView, UIResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PeriBerriHiddenTextField"]
    struct HiddenTextField;

    impl HiddenTextField {
        #[unsafe(method(textChanged))]
        fn text_changed(&self) {
            let text = self.text().map(|text| text.to_string()).unwrap_or_default();
            if self.markedTextRange().is_some() {
                push_typed(FrameInputEvent::Composition { text });
                return;
            }
            push_typed(FrameInputEvent::Composition { text: String::new() });
            if !text.is_empty() {
                push_typed(FrameInputEvent::Text { text });
                self.setText(None);
            }
        }

        #[unsafe(method(returnPressed))]
        fn return_pressed(&self) {
            push_key("Enter");
        }

        /// The game holds the text, so there is none here that this could delete, but for a composition.
        #[unsafe(method(deleteBackward))]
        fn delete_backward(&self) {
            if self.markedTextRange().is_none() {
                push_key("Backspace");
            }
            // SAFETY: `deleteBackward` is a method of `UITextField`.
            let _: () = unsafe { msg_send![super(self), deleteBackward] };
        }
    }
);

fn push_typed(event: FrameInputEvent) {
    SHARED.with(|shared| shared.typed.borrow_mut().push(event));
}

fn push_key(code: &str) {
    push_typed(FrameInputEvent::KeyDown { code: code.into(), repeat: false });
    push_typed(FrameInputEvent::KeyUp { code: code.into() });
}

impl HiddenTextField {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        // SAFETY: `init` is an initializer of `UITextField`, and both actions take no argument.
        unsafe {
            let field: Retained<Self> = msg_send![Self::alloc(mtm), init];
            field.addTarget_action_forControlEvents(Some(&field), sel!(textChanged), UIControlEvents::EditingChanged);
            field.addTarget_action_forControlEvents(Some(&field), sel!(returnPressed), UIControlEvents::EditingDidEndOnExit);
            field.setAutocorrectionType(UITextAutocorrectionType::No);
            field.setAutocapitalizationType(UITextAutocapitalizationType::None);
            // UIKit gives the keyboard to no field that is hidden or fully clear.
            field.setAlpha(0.02);
            field.setUserInteractionEnabled(false);
            field
        }
    }
}

define_class!(
    // SAFETY: `UIViewController` may be subclassed, and `GameViewController` does not implement `Drop`.
    #[unsafe(super(UIViewController, UIResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PeriBerriGameViewController"]
    struct GameViewController;

    impl GameViewController {
        #[unsafe(method(prefersStatusBarHidden))]
        fn prefers_status_bar_hidden(&self) -> bool {
            true
        }

        #[unsafe(method(prefersHomeIndicatorAutoHidden))]
        fn prefers_home_indicator_auto_hidden(&self) -> bool {
            true
        }
    }
);

define_class!(
    // SAFETY: `UIResponder` may be subclassed, and `AppDelegate` does not implement `Drop`.
    #[unsafe(super(UIResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PeriBerriAppDelegate"]
    struct AppDelegate;

    unsafe impl NSObjectProtocol for AppDelegate {}

    unsafe impl UIApplicationDelegate for AppDelegate {
        #[unsafe(method_id(application:configurationForConnectingSceneSession:options:))]
        fn scene_configuration(
            &self,
            _: &UIApplication,
            session: &UISceneSession,
            _: &UISceneConnectionOptions,
        ) -> Retained<UISceneConfiguration> {
            let configuration =
                UISceneConfiguration::configurationWithName_sessionRole(None, &session.role(), self.mtm());
            // SAFETY: `SceneDelegate` implements `UIWindowSceneDelegate`.
            unsafe { configuration.setDelegateClass(Some(SceneDelegate::class())) };
            configuration
        }
    }
);

define_class!(
    // SAFETY: `UIResponder` may be subclassed, and `SceneDelegate` does not implement `Drop`.
    #[unsafe(super(UIResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PeriBerriSceneDelegate"]
    struct SceneDelegate;

    unsafe impl NSObjectProtocol for SceneDelegate {}

    unsafe impl UISceneDelegate for SceneDelegate {
        #[unsafe(method(scene:willConnectToSession:options:))]
        fn will_connect(&self, scene: &UIScene, _: &UISceneSession, _: &UISceneConnectionOptions) {
            let Some(scene) = scene.downcast_ref::<UIWindowScene>() else { return };
            let is_first = SHARED.with(|shared| shared.window.borrow().is_none());
            open_window(scene, self.mtm());
            if !is_first {
                return;
            }
            // The game must not start inside this call, because it never returns. A block on the main queue would not do
            // either: the queue runs one block at a time, so no other block would run for as long as the game does.
            // SAFETY: `startGame` takes no argument.
            unsafe {
                let _: () = msg_send![self, performSelector: sel!(startGame), withObject: None::<&AnyObject>, afterDelay: 0.0f64];
            }
        }

        #[unsafe(method(sceneDidEnterBackground:))]
        fn did_enter_background(&self, _: &UIScene) {
            SHARED.with(|shared| shared.in_background.set(true));
        }

        #[unsafe(method(sceneWillEnterForeground:))]
        fn will_enter_foreground(&self, _: &UIScene) {
            SHARED.with(|shared| shared.in_background.set(false));
        }
    }

    unsafe impl UIWindowSceneDelegate for SceneDelegate {}

    impl SceneDelegate {
        #[unsafe(method(startGame))]
        fn start_game(&self) {
            let Launch { main, argc, argv } =
                SHARED.with(|shared| shared.launch.get()).expect("run_ios_app sets it before UIKit starts");
            process::exit(main(argc, argv));
        }
    }
);

/// Shows the view of the game in `scene`. iOS may drop a scene and connect another while the game runs, so the view
/// moves over with the surface that draws to its layer.
fn open_window(scene: &UIWindowScene, mtm: MainThreadMarker) {
    let window = UIWindow::initWithWindowScene(UIWindow::alloc(mtm), scene);
    SHARED.with(|shared| {
        let view = shared
            .view
            .borrow_mut()
            .get_or_insert_with(|| {
                let view = GameView::new(window.bounds(), mtm);
                view.setMultipleTouchEnabled(true);
                // UIKit sends no touches to a view that shows nothing, as before the first frame.
                view.setBackgroundColor(Some(&UIColor::blackColor()));
                view.setContentScaleFactor(scene.screen().nativeScale());
                view
            })
            .clone();
        // SAFETY: `init` is an initializer of `UIViewController`.
        let controller: Retained<GameViewController> = unsafe { msg_send![GameViewController::alloc(mtm), init] };
        controller.setView(Some(&view));
        window.setRootViewController(Some(&controller));
        window.makeKeyAndVisible();
        *shared.window.borrow_mut() = Some(window);
    });
}

/// Starts UIKit, which calls `main` once there is a view to draw in.
pub fn run_ios_app(main: GameMain, argc: c_int, argv: *const *const c_char) -> ! {
    let mtm = MainThreadMarker::new().expect("the entry point runs on the main thread");
    SHARED.with(|shared| shared.launch.set(Some(Launch { main, argc, argv })));
    UIApplication::main(None, Some(&NSString::from_class(AppDelegate::class())), mtm)
}

pub struct WindowHost {
    view: Retained<GameView>,
    input: WindowInput,
    text_field: Option<Retained<HiddenTextField>>,
}

impl WindowHost {
    /// The size, the aspect ratio and the title have no meaning here, because the game fills the screen.
    pub fn open(_: u32, _: u32, _: Option<f64>, _: f64, _: String) -> Result<Self, String> {
        let view = SHARED
            .with(|shared| shared.view.borrow().clone())
            .ok_or("UIKit is not running; the executable must start at periberri_ios_main")?;
        Ok(Self { view, input: WindowInput::default(), text_field: None })
    }

    pub fn create_surface(&self, instance: &wgpu::Instance) -> Result<wgpu::Surface<'static>, String> {
        let layer = Retained::as_ptr(&self.view.layer()).cast_mut().cast();
        // SAFETY: `layer_class` makes this a `CAMetalLayer`. The surface retains it.
        unsafe { instance.create_surface_unsafe(wgpu::SurfaceTargetUnsafe::CoreAnimationLayer(layer)) }
            .map_err(|e| format!("surface: {e}"))
    }

    /// Lets UIKit work for `wait`. In the background it returns only when the player comes back, because iOS ends
    /// programs that draw there.
    pub fn pump(&mut self, wait: Duration) -> bool {
        autoreleasepool(|_| {
            run_loop(wait.as_secs_f64(), false);
            // One pass handles one source only, and there may be more touches waiting.
            while run_loop(0.0, true) == CFRunLoopRunResult::HandledSource {}
            while SHARED.with(|shared| shared.in_background.get()) {
                run_loop(BACKGROUND_WAIT_SECONDS, true);
            }
        });
        for change in SHARED.with(|shared| shared.touch_changes.take()) {
            self.input.change_touch(change.id, change.phase, (change.x, change.y), change.pressure);
        }
        self.input.events.extend(SHARED.with(|shared| shared.typed.take()));
        true
    }

    pub fn metrics(&self) -> WindowMetrics {
        let size = self.view.bounds().size;
        let scale = self.view.contentScaleFactor();
        let (width, height) = ((size.width * scale).round() as u32, (size.height * scale).round() as u32);
        WindowMetrics { width, height, scale, content: fit_aspect_ratio(width, height, scale, None) }
    }

    pub fn input(&mut self) -> &mut WindowInput {
        &mut self.input
    }

    /// iOS shows no title bar.
    pub fn set_title_bar(&mut self, _: bool, _: f64, _: [(f64, f64); 3]) {}

    pub fn title_bar_state(&self) -> TitleBarState {
        TitleBarState::default()
    }

    /// iOS shows no title.
    pub fn set_title(&self, _: &str) {}

    /// The game always fills the screen.
    pub fn set_fullscreen(&self, _: bool) {}

    pub fn is_fullscreen(&self) -> bool {
        true
    }

    /// Shows the keyboard for a text field with its caret at `(x, y)`, or puts it away.
    pub fn set_text_input(&mut self, field: TextField, (x, y): (f64, f64), (width, height): (f64, f64)) {
        let is_new = self.input.text_field != field;
        self.input.text_field = field;
        if field == TextField::None {
            if let Some(hidden) = self.text_field.take() {
                hidden.resignFirstResponder();
                hidden.removeFromSuperview();
            }
            return;
        }
        let view = &self.view;
        let hidden = self.text_field.get_or_insert_with(|| {
            let hidden = HiddenTextField::new(view.mtm());
            view.addSubview(&hidden);
            hidden
        });
        hidden.setFrame(CGRect::new(CGPoint::new(x, y), CGSize::new(width.max(1.0), height)));
        if is_new {
            hidden.setKeyboardType(if field == TextField::Number { UIKeyboardType::DecimalPad } else { UIKeyboardType::Default });
            hidden.reloadInputViews();
            hidden.becomeFirstResponder();
        }
    }

    /// There is no pointer to lock, so `pointer_locked` stays false as in a browser that refuses.
    pub fn set_pointer_lock(&mut self, _: bool) -> Result<(), String> {
        Ok(())
    }
}

fn run_loop(seconds: f64, return_after_source: bool) -> CFRunLoopRunResult {
    // SAFETY: The mode is a constant of Core Foundation.
    CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, seconds, return_after_source)
}

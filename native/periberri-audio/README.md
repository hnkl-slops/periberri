# `periberri-audio`

Mixes and plays the sound of games compiled with PerryTS, and decodes Ogg Vorbis. `NativeAudioSink` and `NativeMixer` in `pkgs/hal/src/native/` call it.

All of it needs the `audio-native` feature. It adds `cpal`, which opens the device: CoreAudio on macOS and iOS, WASAPI on Windows, ALSA on Linux. It also adds `web-audio-api`, which mixes, and `lewton`, which decodes. The tests need no device. Those of the mixer need the feature.

```bash
cargo test --manifest-path native/Cargo.toml -p periberri-audio --features audio-native
```

## How the sound gets out

`AudioMixer` of `@periberri/audio` hands its sounds to `mixer.rs`, which builds them out of nodes of the Web Audio API. A thread of `web-audio-api` mixes them, so a slow frame of the game is not heard.

- That thread asks the system for real-time priority. Without it, a busy machine holds the thread up for up to a second.
- It keeps the pace of its own clock and puts the mix into a ring buffer (`ring.rs`), from which the device takes it. `web-audio-api` can drive the device by itself, but does not recover from one that went away.
- `steady.rs` keeps about 10 ms queued. The device takes 256 frames at once where it lets one choose, which is 5 ms more. After a gap it keeps more, up to 40 ms. It speeds the sound up or down by at most 0.2% to stay level with the clock of the device.
- `obstacle.rs` filters what walls and air take. `BiquadFilterNode` of `web-audio-api` 1.8 is [not freed after its sound](https://github.com/orottier/web-audio-api-rs/issues/674), so do not make one per sound.
- `sides.rs` gives a direction to the sounds that do not go through the shape of a head. `PannerNode` turns one right beside the ears into NaN, and the limiter would stay silent for good after that.
- `resampler.rs` fits 48 kHz to the rate of the device.
- Without a device, or after it went away, the crate looks for one every second.

`WebMixer` in `pkgs/hal/src/web/mixer.ts` puts the sounds together in the same way in browsers. Change the two together.

## C ABI (`mixer_abi.rs` and `decode.rs`)

- `periberri_audio_mixer_*`: the functions of `PlatformMixer` in `pkgs/hal/src/audio.ts`
- `periberri_audio_decode(file, len, sample_rate) -> u32` starts to decode on a thread of its own
- `periberri_audio_decoded_frames(handle) -> f64`
- `periberri_audio_take_decoded(handle, out, len)`

`package.json` declares them under `perry.nativeLibrary`, for macOS, iOS, Windows and Linux. `perry/` is the wrapper crate that Perry builds as a static library. On Linux the build needs the headers of ALSA and pkg-config, and the game links `libasound`. It has been heard on macOS only.

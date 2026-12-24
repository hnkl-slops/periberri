# `@periberri/audio`

Sound synthesis, and the music, voices and effects of a game. Clips are `Float32Array` samples at 48 kHz.

`decodeWav()` reads 16-bit WAV files. For compressed files such as Ogg Vorbis, call `decode()` of the `AudioSink` in `@periberri/hal`. Nothing is streamed: a clip is decoded as a whole before it plays.

## Modules

- **`dsp.ts` — Physical Modal DSP Synthesizer**:
  - Deterministic PRNG backed by `@periberri/core`'s `Rng` (`mulberry32`) so the same seed gives the same waveform. This is tested within one JavaScript engine, not across engines.
  - Building blocks: `friedlander` blast wave, `contactGain`, `radiationGain`, `strike` modal synthesis, Kirchhoff `rectangularPlateModes`, `hertzContact`, `evaluateAdsr`, filters (`lowpass`, `highpass`, `resonate`), Woodworth ITD `placeStereo`, `applyEarlyReflections`, and multi-layer `synthesizeSfx`.
- **`mixer.ts` — What plays, and Lip-Sync**:
  - `attachSink(hal.audio)` connects it to the mixer of the platform, which makes the sound: the nodes of the Web Audio API in browsers, and the `web-audio-api` crate in native games. What is started before begins then.
  - Bus tree: `Master -> { BGM, BGS (multi-loop environmental ambience with crossfade), SE, Voice -> SpeakerBus[actorId] }`.
  - `mixer.placed` plays sounds at places round a listener (`spatial.ts`): direction, distance, air absorption, muffling behind walls, echoes, loops that move. Up to 16 at a time go through the shape of a head, which tells front from behind.
  - `setRoomReverb(impulse)` and the `hall` option of `playBgm` ring a sound with an impulse response of 48 kHz.
  - A limiter turns the whole mix down when it would clip.
  - Sample-accurate loop points and smooth crossfades for BGM & independent BGS slots.
  - Per-speaker config controls (`setSpeakerVolume`, `setSpeakerMuted`) and a smoothed RMS envelope (`getSpeakerEnvelope`).
  - `syncVoiceToActors(mixer, store)` writes per-speaker RMS envelopes into `WorldStore`'s `ActorTable` `mouthOpen` column matched by internal `actorKey` (not the display name). Call it every frame. A muted speaker's mouth does not move.

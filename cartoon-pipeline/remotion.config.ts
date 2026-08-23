import { Config } from '@remotion/cli/config';

/*
 * Long-form render settings. A 22-minute 1080p30 episode is ~40,000 frames,
 * so these choices matter a lot more than they would for a 15-second clip.
 */

Config.setVideoImageFormat('jpeg');   // markedly faster than png for photographic frames
Config.setJpegQuality(90);
Config.setCodec('h264');
Config.setCrf(20);                    // visually transparent for flat cartoon art
Config.setPixelFormat('yuv420p');     // required for YouTube/QuickTime compatibility
Config.setAudioCodec('aac');
Config.setOverwriteOutput(true);
Config.setChromiumOpenGlRenderer('angle');
Config.setDelayRenderTimeoutInMilliseconds(120_000);

/*
 * No publicDir is set here on purpose. Each episode has its own, and both
 * entry points pass it explicitly:
 *   render — bundle({ publicDir }) in src/render/render.ts
 *   studio — npm run studio -- --public-dir out/ep-001/public
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Compile the pure TypeScript module with the repo's existing compiler.
const source = readFileSync(
  new URL("../src/components/player/heatmap/staticMedia.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { isImageFilePath, isStaticImageMedia } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

const media = (overrides) => ({
  path: "",
  duration: 0,
  width: 0,
  height: 0,
  has_video: false,
  video_ready: false,
  video_codec: "",
  ...overrides,
});

test("still pictures are detected by extension before the metadata probe settles", () => {
  for (const path of [
    "C:\\Pictures\\photo.JPG",
    "/home/user/art.png",
    "clip.webp",
    "scan.tiff",
    "still.gif",
  ]) {
    assert.equal(isImageFilePath(path), true, path);
    assert.equal(isStaticImageMedia(media({ path }), 0), true, path);
  }
  assert.equal(isImageFilePath("movie.mkv"), false);
  assert.equal(isImageFilePath(".jpg"), false, "dot-only names have no extension");
  assert.equal(isImageFilePath("folder.jpg/file.mkv"), false, "only the file name counts");
});

test("a loading video with duration 0 does not match the static gate", () => {
  // Freshly opened video: mpv has reported the path, but no probe/dimensions yet.
  assert.equal(isStaticImageMedia(media({ path: "C:\\video\\movie.mkv" }), 0), false);
  // Video track discovered, but video output is not ready yet and duration is still 0.
  assert.equal(
    isStaticImageMedia(
      media({ path: "C:\\video\\movie.mkv", has_video: true, video_ready: false }),
      0,
    ),
    false,
  );
  // Even after readiness, a real video has a positive duration.
  assert.equal(
    isStaticImageMedia(
      media({
        path: "C:\\video\\movie.mkv",
        has_video: true,
        video_ready: true,
        width: 1920,
        height: 1080,
      }),
      12.4,
    ),
    false,
  );
});

test("a picture with an unusual extension is caught once video output is ready", () => {
  const picture = media({
    path: "C:\\Pictures\\image.bin",
    has_video: true,
    video_ready: true,
    width: 800,
    height: 600,
  });
  assert.equal(isStaticImageMedia(picture, 0), true);
  assert.equal(isStaticImageMedia({ ...picture, video_ready: false }, 0), false);
  assert.equal(isStaticImageMedia({ ...picture, has_video: false }, 0), false);
  assert.equal(isStaticImageMedia({ ...picture, width: 0 }, 0), false);
});

test("audio files, remote streams and animated images keep their current behaviour", () => {
  assert.equal(
    isStaticImageMedia(media({ path: "C:\\Music\\song.mp3" }), 0),
    false,
    "audio-only media must still reach the NoVideoStream handling",
  );
  assert.equal(
    isStaticImageMedia(media({ path: "C:\\Music\\song.mp3" }), 185),
    false,
  );
  assert.equal(
    isStaticImageMedia(
      media({
        path: "https://example.com/live",
        has_video: true,
        video_ready: true,
        width: 1280,
        height: 720,
      }),
      0,
    ),
    false,
    "remote stream with unknown duration is not treated as a picture",
  );
  assert.equal(
    isStaticImageMedia(
      media({
        path: "C:\\Pictures\\anim.gif",
        has_video: true,
        video_ready: true,
        width: 320,
        height: 240,
      }),
      5.0,
    ),
    false,
    "animated GIF has a duration and remains analysable",
  );
  assert.equal(isStaticImageMedia(null, 0), false);
});

test("remote image URLs strip query and fragment while local '#' filenames remain intact", () => {
  assert.equal(
    isStaticImageMedia(media({ path: "https://example.com/photo.png?size=large#view" }), 0),
    true,
  );
  assert.equal(
    isStaticImageMedia(media({ path: "https://example.com/stream.m3u8?token=abc" }), 0),
    false,
  );
  assert.equal(
    isStaticImageMedia(media({ path: "C:\\Pictures\\shot #1.webp" }), 0),
    true,
  );
  assert.equal(
    isStaticImageMedia(media({ path: "C:\\Pictures\\photo.png#1" }), 0),
    false,
  );
});

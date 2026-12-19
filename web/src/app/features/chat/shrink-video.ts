/** Short chat videos: at most 5 seconds, about 720p, ~2 Mbit/s (≈1.3 MB per clip). */
export const MAX_VIDEO_SECONDS = 5;
/** The storage bucket's limit. */
const MAX_BYTES = 5 * 1024 * 1024;
/** Clips this small are sent as they are (no re-recording). */
const KEEP_AS_IS_BYTES = 3 * 1024 * 1024;
const LONG_SIDE = 1280;
const VIDEO_BITS = 2_000_000;
const AUDIO_BITS = 128_000;

export interface ShrunkVideo {
  blob: Blob;
  width: number;
  height: number;
  ext: 'mp4' | 'webm';
  /** Seconds (at most 5). */
  duration: number;
  /** Small preview frame as a data URL (stored inside the message). */
  poster: string;
}

/**
 * The best recording format this browser has. MP4 first: every phone can play it
 * (iPhones can't always play WebM).
 */
export function recorderFormat(): { mimeType: string; ext: 'mp4' | 'webm' } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates: [string, 'mp4' | 'webm'][] = [
    ['video/mp4;codecs=avc1,mp4a.40.2', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp8,opus', 'webm'],
    ['video/webm', 'webm'],
  ];
  for (const [mimeType, ext] of candidates) {
    if (MediaRecorder.isTypeSupported(mimeType)) return { mimeType, ext };
  }
  return null;
}

export function recorderOptions(mimeType: string): MediaRecorderOptions {
  return { mimeType, videoBitsPerSecond: VIDEO_BITS, audioBitsPerSecond: AUDIO_BITS };
}

/** Width and height scaled so the long side is at most 1280 (even numbers, for encoders). */
export function fitSize(w: number, h: number): { width: number; height: number } {
  const scale = Math.min(1, LONG_SIDE / Math.max(w, h, 1));
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(w), height: even(h) };
}

/** A ~320 px JPEG of what's on the canvas or video, as a data URL. */
export function posterFrom(source: HTMLVideoElement | HTMLCanvasElement): string {
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const scale = Math.min(1, 320 / Math.max(w, h, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.6);
}

function once(target: EventTarget, ok: string, fail = 'error', ms = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('timeout')), ms);
    const done = (err?: Error) => {
      clearTimeout(timer);
      target.removeEventListener(ok, onOk);
      target.removeEventListener(fail, onFail);
      if (err) reject(err);
      else resolve();
    };
    const onOk = () => done();
    const onFail = () => done(new Error(fail));
    target.addEventListener(ok, onOk);
    target.addEventListener(fail, onFail);
  });
}

const UNSUPPORTED = "This video can't be used on this phone. Try a shorter clip.";

/**
 * Makes a picked video ready for chat. Short, small MP4s are kept as they are; anything else is
 * re-recorded at 720p (taking as long as the clip plays, at most 5 s). Longer clips keep their
 * first 5 seconds (`cut` says so).
 */
export async function shrinkVideo(
  file: File,
  onProgress?: (fraction: number) => void,
): Promise<{ video: ShrunkVideo; cut: boolean }> {
  if (!file.type.startsWith('video/')) throw new Error('Please choose a video.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  try {
    await once(video, 'loadeddata').catch(() => {
      throw new Error(UNSUPPORTED);
    });
    const duration = Number.isFinite(video.duration) ? video.duration : MAX_VIDEO_SECONDS;
    const cut = duration > MAX_VIDEO_SECONDS + 0.2;
    const fmt = recorderFormat();
    const keepAsIs =
      /^video\/(mp4|quicktime)$/.test(file.type) && !cut && file.size <= KEEP_AS_IS_BYTES;

    if (keepAsIs || !fmt) {
      if (cut || file.size > MAX_BYTES || !/^video\/(mp4|webm|quicktime)$/.test(file.type)) {
        throw new Error(UNSUPPORTED);
      }
      // First frame for the preview.
      video.currentTime = Math.min(0.1, duration / 2);
      await once(video, 'seeked', 'error', 5000).catch(() => undefined);
      return {
        video: {
          blob: file.type === 'video/quicktime' ? new Blob([file], { type: 'video/mp4' }) : file,
          width: video.videoWidth,
          height: video.videoHeight,
          ext: file.type === 'video/webm' ? 'webm' : 'mp4',
          duration: Math.round(duration * 10) / 10,
          poster: posterFrom(video),
        },
        cut: false,
      };
    }

    const limit = Math.min(duration, MAX_VIDEO_SECONDS);
    const { width, height } = fitSize(video.videoWidth, video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(UNSUPPORTED);
    ctx.drawImage(video, 0, 0, width, height);
    const poster = posterFrom(canvas);

    const stream = canvas.captureStream(30);
    // Sound: routed through Web Audio (works on iPhones too, which can't capture a video element).
    let audio: AudioContext | null = null;
    try {
      audio = new AudioContext();
      const source = audio.createMediaElementSource(video);
      const dest = audio.createMediaStreamDestination();
      source.connect(dest);
      dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      await audio.resume();
    } catch {
      video.muted = true;
    }

    const recorder = new MediaRecorder(stream, recorderOptions(fmt.mimeType));
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = once(recorder, 'stop', 'error', 30_000);

    let running = true;
    const draw = () => {
      if (!running) return;
      ctx.drawImage(video, 0, 0, width, height);
      onProgress?.(Math.min(1, video.currentTime / limit));
      if (video.currentTime >= limit || video.ended) {
        running = false;
        video.pause();
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      requestAnimationFrame(draw);
    };
    video.currentTime = 0;
    recorder.start(250);
    try {
      await video.play();
    } catch {
      // Sound playback refused: record without it.
      video.muted = true;
      await video.play();
    }
    video.addEventListener('ended', () => draw(), { once: true });
    requestAnimationFrame(draw);
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    void audio?.close().catch(() => undefined);

    const blob = new Blob(chunks, { type: fmt.mimeType.split(';')[0] });
    if (!blob.size) throw new Error(UNSUPPORTED);
    if (blob.size > MAX_BYTES) throw new Error('That video is too large. Try a shorter clip.');
    return {
      video: {
        blob,
        width,
        height,
        ext: fmt.ext,
        duration: Math.round(limit * 10) / 10,
        poster,
      },
      cut,
    };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

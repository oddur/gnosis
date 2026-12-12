// The tour video (components/TourVideo.astro). The script adds a large Play button over the poster and hides the
// native controls until the first Play, because they cover the captions in the picture. After that they stay on. It
// also chooses 1080p for wide players on the first Play, and pauses the video when it scrolls out of view.
// Nothing downloads until the visitor plays the video (preload="none").
const player = document.querySelector<HTMLElement>('[data-tour-video]');
const video = player?.querySelector('video');
const source = video?.querySelector('source');
const play = player?.querySelector<HTMLButtonElement>('.tour-play');
const failed = document.querySelector<HTMLElement>('[data-tour-error]');

// If the visitor already started the video with the native controls before this script ran, leave it alone.
if (video && source && play && video.paused && video.currentTime === 0) {
  const small = source.src;
  const large = video.dataset.srcLarge;
  let started = false;
  const showError = () => {
    if (failed) failed.hidden = false;
  };
  const start = () => {
    video.play().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) showError();
    });
  };
  // The 1080p file failed before playback started: fall back to 720p once.
  source.addEventListener('error', () => {
    if (!started && source.src !== small) {
      source.src = small;
      video.load();
      start();
    } else showError();
  });
  video.addEventListener('playing', () => (started = true));
  video.addEventListener('play', () => {
    play.hidden = true;
    video.controls = true;
  });
  video.controls = false;
  play.hidden = false;
  play.addEventListener('click', () => {
    if (large && video.clientWidth * window.devicePixelRatio > 1280) {
      source.src = large;
      video.load();
    }
    video.focus();
    start();
  });
}

if (video) {
  // Picture-in-Picture and full screen keep playing when the page scrolls.
  const presented = () => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    const mode = (video as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode;
    return (
      document.pictureInPictureElement === video ||
      Boolean((document.fullscreenElement ?? doc.webkitFullscreenElement)?.contains(video)) ||
      (mode !== undefined && mode !== 'inline')
    );
  };
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting && !video.paused && !presented()) video.pause();
  }).observe(video);
}

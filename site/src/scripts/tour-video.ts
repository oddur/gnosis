// The tour video (components/TourVideo.astro). Picks the 1080p file when the player is wider than the 720p file on
// screen, and adds a large Play button over the poster. Nothing plays until the visitor asks: the button, the native
// controls, or the keyboard.
const player = document.querySelector<HTMLElement>('[data-tour-video]');
const video = player?.querySelector('video');
const play = player?.querySelector<HTMLButtonElement>('.tour-play');
const failed = document.querySelector<HTMLElement>('[data-tour-error]');
// If the visitor already started the video with the native controls before this script ran, leave it alone.
if (player && video && play && video.paused && video.currentTime === 0) {
  const source = video.querySelector('source');
  const large = video.dataset.srcLarge;
  // The Play button stands in for the native controls until the first play.
  const start = () => {
    play.hidden = true;
    video.controls = true;
    if (failed) failed.hidden = true;
  };
  const showPlay = () => {
    video.controls = false;
    play.hidden = false;
  };
  // A rejected play(), or a file that fails to load: bring the Play button back, with a link to the file.
  const fail = () => {
    const hadFocus = document.activeElement === video;
    video.pause();
    showPlay();
    if (failed) failed.hidden = false;
    if (hadFocus) play.focus();
  };
  showPlay();
  play.addEventListener('click', () => {
    // Choose the file on the first play: load() makes Chrome fetch even with preload="none".
    if (source && large && source.src !== large && video.clientWidth * window.devicePixelRatio > 1280) {
      source.src = large;
      video.load();
      failed?.querySelector('a')?.setAttribute('href', large);
    }
    start();
    video.focus();
    video.play().catch(fail);
  });
  // With <source> children, play() can stay pending when the file fails, so listen for the source's error too.
  source?.addEventListener('error', fail);
  video.addEventListener('error', fail);
  video.addEventListener('play', start);
}
if (video) {
  // Pause the video when it scrolls out of view, so it does not play on unseen. Picture-in-Picture and full screen
  // keep playing.
  const presented = () => {
    const webkitMode = (video as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode;
    return (
      document.pictureInPictureElement === video ||
      document.fullscreenElement !== null ||
      (webkitMode !== undefined && webkitMode !== 'inline')
    );
  };
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting && !video.paused && !presented()) video.pause();
  }).observe(video);
}

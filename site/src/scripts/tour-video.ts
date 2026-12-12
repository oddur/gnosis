// The tour video (components/TourVideo.astro). Picks the 1080p file when the player is wider than the 720p file on
// screen, and adds a large Play button over the poster. Nothing plays until the visitor asks: the button, the native
// controls, or the keyboard.
const player = document.querySelector<HTMLElement>('[data-tour-video]');
const video = player?.querySelector('video');
const play = player?.querySelector<HTMLButtonElement>('.tour-play');
if (player && video && play) {
  const source = video.querySelector('source');
  const large = video.dataset.srcLarge;
  // preload="none", so changing the source before the first play downloads nothing.
  if (source && large && video.clientWidth * window.devicePixelRatio > 1280) {
    source.src = large;
    video.load();
  }
  // The Play button stands in for the native controls until the first play.
  const start = () => {
    play.hidden = true;
    video.controls = true;
  };
  video.controls = false;
  play.hidden = false;
  play.addEventListener('click', () => {
    start();
    video.focus();
    void video.play();
  });
  video.addEventListener('play', start);
  // Pause the video when it scrolls out of view, so it does not play on unseen.
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting && !video.paused) video.pause();
  }).observe(video);
}

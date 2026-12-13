// The tour video (components/TourVideo.astro). The script adds a large Play button over the poster and hides the
// native controls until the first Play, because they cover the captions in the picture. After that they stay on. It
// also chooses 1080p for wide players on the first Play, and pauses the video when it scrolls out of view.
// Nothing downloads until the visitor plays the video (preload="none").
//
// The chapters beside the video become buttons. A chapter button plays the video from that chapter's start, and the
// chapter that plays is marked with aria-current.
const player = document.querySelector<HTMLElement>('[data-tour-video]');
const video = player?.querySelector('video');
const source = video?.querySelector('source');
const play = player?.querySelector<HTMLButtonElement>('.tour-play');
const failed = document.querySelector<HTMLElement>('[data-tour-error]');
const chapters = [...document.querySelectorAll<HTMLElement>('[data-chapter-start]')].map((item) => ({
  item,
  start: Number(item.dataset.chapterStart),
}));

if (video && source && play) {
  const small = source.src;
  const large = video.dataset.srcLarge;
  // If the visitor already started the video with the native controls before this script ran, leave its source and
  // controls alone.
  let prepared = !(video.paused && video.currentTime === 0);
  let started = prepared;
  // A seek waits until the browser knows the video's duration (preload="none" loads nothing before the first Play).
  let pendingSeek: number | undefined;
  const showError = () => {
    if (failed) failed.hidden = false;
  };
  const seek = (time: number) => {
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) video.currentTime = time;
    else pendingSeek = time;
  };
  video.addEventListener('loadedmetadata', () => {
    if (pendingSeek !== undefined) video.currentTime = pendingSeek;
    pendingSeek = undefined;
  });
  const start = (time?: number) => {
    if (!prepared) {
      prepared = true;
      if (large && video.clientWidth * window.devicePixelRatio > 1280) {
        source.src = large;
        video.load();
      }
    }
    if (time !== undefined) seek(time);
    video.play().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) showError();
    });
  };
  // The 1080p file failed before playback started: fall back to 720p once.
  source.addEventListener('error', () => {
    if (!started && source.src !== small) {
      const time = pendingSeek;
      source.src = small;
      video.load();
      start(time);
    } else showError();
  });
  video.addEventListener('playing', () => (started = true));
  video.addEventListener('play', () => {
    play.hidden = true;
    video.controls = true;
  });
  if (!prepared) {
    video.controls = false;
    play.hidden = false;
  }
  play.addEventListener('click', () => {
    video.focus();
    start();
  });

  // Each chapter heading's text moves into a button, so that the list stays plain text without JavaScript.
  for (const { item, start: time } of chapters) {
    const heading = item.querySelector('h3');
    if (!heading) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tour-chapter-button';
    const hint = document.createElement('span');
    hint.className = 'visually-hidden';
    hint.textContent = 'Play from ';
    button.append(hint, ...heading.childNodes);
    heading.append(button);
    button.addEventListener('click', () => {
      // On narrow screens the list is under the video: bring the video into view.
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      player!.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      start(time);
    });
  }
  let current = -1;
  const mark = () => {
    let index = -1;
    if (started || !video.paused) {
      const time = pendingSeek ?? video.currentTime;
      chapters.forEach((chapter, at) => {
        if (time >= chapter.start - 0.25) index = at;
      });
    }
    if (index === current) return;
    current = index;
    chapters.forEach(({ item }, at) => {
      const button = item.querySelector('button');
      item.classList.toggle('is-current', at === index);
      if (at === index) button?.setAttribute('aria-current', 'true');
      else button?.removeAttribute('aria-current');
    });
  };
  for (const event of ['timeupdate', 'seeked', 'playing', 'play']) video.addEventListener(event, mark);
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

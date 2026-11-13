import { h, icon } from '../util.js';
import { pageHeader } from '../components.js';

export function studioView(el) {
  const card = (iconName, title, text, href, cta) => h('a', { class: 'st-card', href },
    h('div', { class: 'st-ico', html: icon(iconName, 30) }),
    h('h2', {}, title), h('p', {}, text), h('span', { class: 'btn primary' }, cta));
  el.append(
    pageHeader('Studio', 'Create and edit your photos and videos'),
    h('div', { class: 'st-cards' },
      card('edit', 'Photo Editor', 'Crop, rotate and straighten, adjust light and colour, apply filters, add text. Save a copy or upload it to Immich as a new photo.', '#/studio/photo', 'Edit a photo'),
      card('wand', 'One-click reel', 'Pick a person, an album or a trip and a song. The best shots are chosen and cut to the beat for you.', '#/studio/reel', 'Make a reel'),
      card('people', 'Growing up', 'One photo of someone for every month of their life, lined up on their face so you watch them grow.', '#/studio/timelapse', 'Make a timelapse'),
      card('film', 'Video Creator', 'Combine photos and clips on a timeline, trim, add titles, transitions and music, then export an MP4 — or upload it straight to Immich.', '#/studio/video', 'Make a video')),
    h('p', { class: 'st-note' }, 'Your originals are never changed. Everything you make is saved as a new file on your PC or as a new item in Immich.'));
  return { title: 'Studio' };
}

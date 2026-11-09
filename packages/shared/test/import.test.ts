import { describe, expect, it } from 'vitest';
import { importChat, makeClassifier } from '../src/import';

// Synthetic chat (made-up links and names).
const chat = [
  '9/11/26, 9:01 pm - A: dekho https://youtu.be/dQw4w9WgXcQ?si=abc',
  '9/11/26, 9:02 pm - B: same one https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5',
  '9/11/26, 9:03 pm - A: https://www.youtube.com/shorts/aaaaaaaaaaa',
  'second line of a message https://www.tiktok.com/@x/video/7301234567890123456',
  '10/11/26, 8:00 am - B: https://vt.tiktok.com/ZSabc123/',
  '10/11/26, 8:01 am - A: https://www.instagram.com/reel/C1aBcD2eFgH/?igsh=xx',
  '10/11/26, 8:02 am - B: https://www.facebook.com/reel/1234567890123456 and https://www.facebook.com/share/r/1AbCdEfGhI/',
  '10/11/26, 8:03 am - A: https://www.pornhub.com/view_video.php?viewkey=abc',
  '10/11/26, 8:04 am - A: https://fmovies.to/watch/some-film',
  '10/11/26, 8:05 am - A: https://123movies.example/film',
  '10/11/26, 8:06 am - B: https://www.example.com/news/article and https://www.youtube.com/@SomeChannel',
  '10/11/26, 8:07 am - B: https://www.instagram.com/some.user/',
  '10/11/26, 8:08 am - A: <Media omitted>',
].join('\n');

describe('importChat', () => {
  const { reels, report } = importChat(chat, { adult: ['private-adult.example'] });

  it('keeps reels, de-duplicates and counts per platform', () => {
    expect(report.linksFound).toBe(14);
    expect(report.kept).toBe(7);
    expect(report.keptByPlatform).toEqual({ youtube: 2, tiktok: 2, instagram: 1, facebook: 2, other: 0 });
    expect(report.needsResolve).toBe(2);
    expect(report.skipped).toEqual({ invalid: 0, adult: 1, piracy: 2, not_a_reel: 3, duplicate: 1 });
  });

  it('records first-seen date and occurrences', () => {
    const yt = reels.find((r) => r.dedupeKey === 'youtube:dQw4w9WgXcQ')!;
    expect(yt.occurrences).toBe(2);
    expect(yt.firstSeen).toBe('9/11/26 9:01 pm');
    // Continuation line inherits the previous message date.
    expect(reels.find((r) => r.platform === 'tiktok' && r.kind === 'video')!.firstSeen).toBe('9/11/26 9:03 pm');
  });

  it('lists not-a-reel hosts but never adult/piracy hosts', () => {
    expect(report.notReelHosts).toEqual({ 'example.com': 1, 'youtube.com': 1, 'instagram.com': 1 });
    expect(JSON.stringify(report)).not.toMatch(/pornhub|fmovies|123movies/);
    expect(JSON.stringify(reels)).not.toMatch(/pornhub|fmovies|123movies/);
  });
});

describe('makeClassifier', () => {
  const classify = makeClassifier({ adult: ['private-adult.example'], piracy: ['mirror.example'] });
  it.each([
    ['https://sub.private-adult.example/v/1', 'adult'],
    ['https://cdn.xhamster.com/x', 'adult'],
    ['https://mirror.example/x', 'piracy'],
    ['https://filmyzilla13.com/movie', 'piracy'],
    ['https://hdmovies2.net/film', 'piracy'],
    ['https://example.org/a', 'not_a_reel'],
  ])('%s -> %s', (url, reason) => {
    const c = classify(url);
    expect(c.keep).toBe(false);
    if (!c.keep) expect(c.reason).toBe(reason);
  });
  it('keeps a facebook reel', () => {
    expect(classify('https://m.facebook.com/reel/1234567890123456').keep).toBe(true);
  });
});

(() => {
  'use strict';

  // One monotonic clock for all reading windows. Views have no side effects:
  // repainting a subtitle or changing its layout never extends its deadline.
  globalThis.NasCaptionTiming = class NasCaptionTiming {
    constructor(clock = () => performance.now()) {
      this.clock = clock;
      this.frozenAt = null;
      this.offset = 0;
      this.reset();
    }

    reset() {
      this.previous = this.current = this.draft = null;
    }

    now() {
      return (this.frozenAt ?? this.clock()) - this.offset;
    }

    setPaused(paused) {
      if (paused === (this.frozenAt !== null)) return false;
      if (paused) this.frozenAt = this.clock();
      else {
        this.offset += this.clock() - this.frozenAt;
        this.frozenAt = null;
      }
      return true;
    }

    static readingWindows(zh, en) {
      // Count Latin text and punctuation within a translation as half-width.
      const units = Array.from(zh.replace(/\s/g, '')).reduce(
        (n, c) => n + (/\p{Script=Han}/u.test(c) ? 1 : .5), 0);
      const words = en.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length || 0;
      const chars = Array.from(en.replace(/\s/g, '')).length;
      const primary = Math.min(12000, Math.max(3600, 1100 + Math.max(units * 220, words * 330, chars * 58)));
      // The top row contains only the translation. A short "Yes" need not
      // occupy that row throughout the next answer, even in bilingual mode.
      const secondary = Math.min(primary, Math.max(1800, 800 + units * 270));
      return {primary, secondary};
    }

    push(raw) {
      const id = raw?.id;
      const zh = String(raw?.zh || '').trim(), en = String(raw?.en || '').trim();
      if (!Number.isSafeInteger(id) || id < 0 || !(zh || en)) return false;
      const final = raw.final !== false;
      // IDs increase within a playback epoch. A completed phrase is authoritative.
      // The same wording spoken twice has two IDs and gets two reading windows.
      if (this.current && id <= this.current.id) return false;
      if (this.draft && id < this.draft.id && !final) return false;
      if (!final && this.draft?.id === id && this.draft.zh === zh && this.draft.en === en) return false;

      const time = this.now();
      const {primary, secondary} = NasCaptionTiming.readingWindows(zh, en);
      const item = {id, zh, en, final, start: time, until: time + primary, retain: time + secondary};
      if (!final) {
        this.draft = item;
      } else {
        this.previous = this.current?.retain > time ? this.current : null;
        this.current = item;
        if (this.draft?.id <= id) this.draft = null;
      }
      return true;
    }

    view(pace = 'sentence') {
      const time = this.now();
      const live = pace === 'live' && this.draft?.until > time;
      const line = live ? this.draft : this.current;
      if (!line) return null;
      const older = live ? this.current : this.previous;
      // Never leave an older isolated line after the newer one disappears.
      // If a long phrase outlasts a short reply, keep both until it is read.
      // Omit a secondary row that would flash for less than 300 ms.
      const previous = older?.retain > time && older.retain - line.start >= 300 &&
        older.zh && older.zh !== line.zh ? older : null;
      if (!previous && line.until <= time) return null;
      // A draft can expire before its predecessor, revealing the confirmed line.
      const deadline = previous ? (live ? Math.min(previous.retain, line.until) : previous.retain) : line.until;
      const delay = this.frozenAt !== null ? null : Math.max(1, Math.ceil(deadline - time));
      return {line, previous, delay};
    }
  };
})();

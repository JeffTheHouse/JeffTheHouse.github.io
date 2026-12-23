/**
 * Type console lines one character at a time.
 * @param {HTMLElement} root
 * @param {object} [options]
 * @param {string[]} options.lines
 * @param {number} [options.charMs=38]
 * @param {number} [options.linePauseMs=420]
 * @param {() => void} [options.onDone]
 */
export function typeConsole(root, options = {}) {
  const lines = options.lines || [];
  const charMs = options.charMs ?? 38;
  const linePauseMs = options.linePauseMs ?? 420;
  const onDone = options.onDone || (() => {});

  const reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  root.innerHTML = '';
  const lineEls = lines.map(() => {
    const el = document.createElement('p');
    el.className = 'console-line';
    root.appendChild(el);
    return el;
  });

  if (reduceMotion || lines.length === 0) {
    lineEls.forEach((el, i) => {
      el.textContent = lines[i];
      el.classList.add('done');
    });
    onDone();
    return { skip: () => {} };
  }

  let lineIndex = 0;
  let charIndex = 0;
  let timer = 0;
  let skipped = false;

  const finish = () => {
    if (timer) window.clearTimeout(timer);
    lineEls.forEach((el, i) => {
      el.textContent = lines[i];
      el.classList.remove('typing');
      el.classList.add('done');
    });
    onDone();
  };

  const tick = () => {
    if (skipped) return;
    const el = lineEls[lineIndex];
    el.classList.add('typing');

    if (charIndex <= lines[lineIndex].length) {
      el.textContent = lines[lineIndex].slice(0, charIndex);
      charIndex += 1;
      timer = window.setTimeout(tick, charMs);
      return;
    }

    el.classList.remove('typing');
    el.classList.add('done');
    lineIndex += 1;
    charIndex = 0;

    if (lineIndex >= lines.length) {
      onDone();
      return;
    }

    timer = window.setTimeout(tick, linePauseMs);
  };

  timer = window.setTimeout(tick, 280);

  return {
    skip() {
      skipped = true;
      finish();
    },
  };
}

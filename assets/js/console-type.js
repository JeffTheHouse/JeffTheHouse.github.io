/**
 * Type console lines one character at a time.
 * The prompt is shown immediately; only the sentence is typed.
 * @param {HTMLElement} root
 * @param {object} [options]
 * @param {string} [options.prompt]
 * @param {string[]} options.lines
 * @param {number} [options.charMs=78]
 * @param {number} [options.linePauseMs=560]
 * @param {() => void} [options.onDone]
 */
export function typeConsole(root, options = {}) {
  const prompt = options.prompt || '';
  const lines = options.lines || [];
  const charMs = options.charMs ?? 78;
  const linePauseMs = options.linePauseMs ?? 560;
  const onDone = options.onDone || (() => {});

  const reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  root.innerHTML = '';
  const lineEls = lines.map(() => {
    const el = document.createElement('p');
    el.className = 'console-line';
    const promptEl = document.createElement('span');
    promptEl.className = 'console-prompt';
    const textEl = document.createElement('span');
    textEl.className = 'console-text';
    el.append(promptEl, textEl);
    root.appendChild(el);
    return { el, promptEl, textEl };
  });

  const sentenceOf = (line) => {
    if (prompt && line.startsWith(prompt)) {
      return line.slice(prompt.length).replace(/^\s+/, '');
    }
    return line;
  };

  const showPrompt = (line) => {
    line.promptEl.textContent = prompt ? `${prompt} ` : '';
  };

  const revealAll = () => {
    lineEls.forEach((line, i) => {
      showPrompt(line);
      line.textEl.textContent = sentenceOf(lines[i]);
      line.el.classList.remove('typing');
      line.el.classList.add('done');
    });
    const last = lineEls[lineEls.length - 1];
    if (last) last.el.classList.add('cursor');
  };

  if (reduceMotion || lines.length === 0) {
    revealAll();
    onDone();
    return { skip: () => {} };
  }

  let lineIndex = 0;
  let charIndex = 0;
  let timer = 0;
  let skipped = false;

  const finish = () => {
    if (timer) window.clearTimeout(timer);
    revealAll();
    onDone();
  };

  const tick = () => {
    if (skipped) return;
    const line = lineEls[lineIndex];

    if (charIndex === 0) {
      showPrompt(line);
      line.textEl.textContent = '';
      line.el.classList.add('typing');
    }

    const sentence = sentenceOf(lines[lineIndex]);
    if (charIndex <= sentence.length) {
      line.textEl.textContent = sentence.slice(0, charIndex);
      charIndex += 1;
      timer = window.setTimeout(tick, charMs);
      return;
    }

    line.el.classList.remove('typing');
    line.el.classList.add('done');
    lineIndex += 1;
    charIndex = 0;

    if (lineIndex >= lines.length) {
      line.el.classList.add('cursor');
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

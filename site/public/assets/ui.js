// Small pieces both pages share: copying text, and code blocks with a copy button.

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or a page without clipboard permission: copy through a hidden text box.
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(box);
    box.select();
    const ok = document.execCommand?.('copy') ?? false;
    box.remove();
    return ok;
  }
}

// A copy button that says "copied" for a moment.
export function copyButton(getText, label = 'copy') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy';
  button.textContent = label;
  button.addEventListener('click', async () => {
    const ok = await copyText(typeof getText === 'function' ? getText() : getText);
    button.textContent = ok ? 'copied' : 'select and copy';
    setTimeout(() => { button.textContent = label; }, 1600);
  });
  return button;
}

// Fill every <div class="code" data-src="..."> with that file's text and a copy button.
export async function fillCode(root = document) {
  for (const box of root.querySelectorAll('.code[data-src]')) {
    const pre = box.querySelector('pre');
    try {
      const text = await (await fetch(box.dataset.src)).text();
      pre.textContent = text.trimEnd();
      box.querySelector('.path').append(copyButton(() => pre.textContent));
    } catch {
      pre.textContent = 'Couldn’t load the template. Download it from ' + box.dataset.src;
    }
  }
}

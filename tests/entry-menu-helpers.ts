export async function menuAction(js: <T = unknown>(code: string) => Promise<T>, label: string, action: string) {
  await js(
    `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&b.getAttribute('aria-label')===${JSON.stringify(label)});if(!b)throw Error('Missing menu '+${JSON.stringify(label)});b.focus();b.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))})()`
  );
  for (let i = 0; i < 100; i++) {
    if (
      await js(`!![...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent===${JSON.stringify(action)})`)
    )
      break;
    await new Promise((r) => setTimeout(r, 30)); // timing-ok: poll
  }
  await js(
    `(()=>{const item=[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent===${JSON.stringify(action)});if(!item)throw Error('Missing action '+${JSON.stringify(action)});window.__menuActionItem=item;item.click()})()`
  );
  // The chosen item's menu has closed (the item is gone or hidden), so the next menu opens fresh.
  for (let i = 0; ; i++) {
    if (await js('!window.__menuActionItem.isConnected||!window.__menuActionItem.checkVisibility()')) return;
    if (i >= 300)
      throw Error(`The menu did not close after ${action}: ${await js<string>("document.querySelector('[role=menu]')?.textContent.slice(0,300)??'no menu'")}`);
    await new Promise((r) => setTimeout(r, 25)); // timing-ok: poll
  }
}

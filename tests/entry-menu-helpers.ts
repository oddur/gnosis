export async function menuAction(js: <T = unknown>(code: string) => Promise<T>, label: string, action: string) {
  await js(
    `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&b.getAttribute('aria-label')===${JSON.stringify(label)});if(!b)throw Error('Missing menu '+${JSON.stringify(label)});window.__menuActionTrigger=b;b.focus();b.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))})()`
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
  // The chosen item's menu has closed (the item is gone or hidden), so the next menu opens fresh. A menu that stays on
  // screen after its action is a bug the reader sees (#645: Review PR… left it over the review).
  const done = '!window.__menuActionItem.isConnected||!window.__menuActionItem.checkVisibility()';
  for (let i = 0; ; i++) {
    if (await js(done)) return;
    if (i >= 300)
      throw Error(`The menu did not close after ${action}: ${await js<string>("JSON.stringify({menu:document.querySelector('[role=menu]')?.textContent.slice(0,300)??'no menu',trigger:window.__menuActionTrigger?.outerHTML.slice(0,200),focus:document.activeElement?.outerHTML.slice(0,200)})")}`);
    await new Promise((r) => setTimeout(r, 25)); // timing-ok: poll
  }
}

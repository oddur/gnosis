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
  // The action has been taken and its menu let go, so the next menu opens fresh: the item is gone or hidden, its trigger
  // no longer says the menu is open (the popup may still be leaving), or the action moved focus out of the menu (one
  // that opens a review keeps the page's focus).
  const done = `(()=>{const item=window.__menuActionItem,trigger=window.__menuActionTrigger;return !item.isConnected||!item.checkVisibility()||trigger?.getAttribute('aria-expanded')!=='true'||!item.closest('[role=menu]')?.contains(document.activeElement)})()`;
  for (let i = 0; ; i++) {
    if (await js(done)) return;
    if (i >= 300)
      throw Error(`The menu did not close after ${action}: ${await js<string>("JSON.stringify({menu:document.querySelector('[role=menu]')?.textContent.slice(0,300)??'no menu',trigger:window.__menuActionTrigger?.outerHTML.slice(0,200),focus:document.activeElement?.outerHTML.slice(0,200)})")}`);
    await new Promise((r) => setTimeout(r, 25)); // timing-ok: poll
  }
}

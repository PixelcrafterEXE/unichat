// View-once media (#115): its own bubble (never the picture inline), opened once in a full-screen viewer without save / forward,
// "Opened" afterwards; phone-only, opened and own ones are not openable; the "View once" toggle when sending one photo.
import { test } from "../lib/test.ts";

const ANNA = "&viewonce=1&chat=wa-1:anna";
const card = (state: string) => `document.querySelector('.messages .viewonce[data-viewonce="${state}"]')`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

export default [
  test("view-once bubbles: never inline, a phone-only one, an opened one and my own one say so", async (t) => {
    await t.open(ANNA);
    await t.waitSel('.messages .viewonce[data-viewonce="ready"]');
    await t.ok("the unopened photo: a button labelled 'View once photo', no picture, no caption", `(()=>{const c=${card("ready")}; const msg=c.closest('.msg'); return c.tagName==='BUTTON' && /View once photo/.test(c.textContent) && !msg.querySelector('img') && !msg.innerText.includes('Just for you')})()`);
    await t.ok("phone only: 'Open it on your phone', not a button", `(()=>{const c=${card("phone")}; return c.tagName==='DIV' && /View once video/.test(c.textContent) && /Open it on your phone/.test(c.textContent)})()`);
    await t.ok("opened: says Opened", `/Opened/.test(${card("opened")}.textContent) && /View once voice message/.test(${card("opened")}.textContent)`);
    await t.ok("my own: not openable by me", `(()=>{const c=${card("sent")}; return c.tagName==='DIV' && c.closest('.msg').classList.contains('mine')})()`);
    await t.contextMenu({ expr: `${card("ready")}.closest('.msg')` }, 500, 300);
    await t.waitSel(".ctxmenu");
    await t.ok("its menu has no Forward / Save image / Share", `(()=>{const t=document.querySelector('.ctxmenu').innerText; return !/Forward|Save image|Share/.test(t) && /Reply/.test(t)})()`);
    await t.ok("no hover Forward button either", `!${card("ready")}.closest('.msg').querySelector('.actions button[title="Forward"]')`);
  }),

  test("open once: full-screen viewer with caption, no download link, no context menu; then Opened and cannot be opened again", async (t) => {
    await t.open(ANNA);
    await t.click('.messages .viewonce[data-viewonce="ready"]');
    await t.waitSel("[data-viewonce-viewer]");
    await t.ok("the photo and its caption are shown", `!!document.querySelector('[data-viewonce-viewer] img') && document.querySelector('[data-viewonce-viewer] .vocap').textContent==='Just for you'`);
    await t.ok("no download link, no draggable picture", `!document.querySelector('[data-viewonce-viewer] a') && document.querySelector('[data-viewonce-viewer] img').draggable===false`);
    await t.ok("the right-click menu is blocked", `(()=>{const e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true}); document.querySelector('[data-viewonce-viewer] img').dispatchEvent(e); return e.defaultPrevented})()`);
    await t.stays("and it does not reach the message's own menu", `document.querySelector('.ctxmenu')`, 300);
    await t.ok("honest about screenshots", `/cannot stop screenshots/.test(document.querySelector('[data-viewonce-viewer]').innerText)`);
    await t.ok("the bubble already says Opened (marked before it was shown)", `!!${card("opened")} && document.querySelectorAll('.messages .viewonce[data-viewonce="opened"]').length===2`);
    await t.click('[data-act="close-viewonce"]');
    await t.not("the viewer is gone", `document.querySelector('[data-viewonce-viewer]')`);
    await t.not("nothing openable is left", `${card("ready")}`);
    await t.ok("the backend was asked once", `window.__viewOnceOpened?.length===1`);
    await t.shot("viewonce-opened");
  }),

  test("sending: 'View once' toggle for one photo on a network that sends it; goes out as view-once, the text as its own message", async (t) => {
    await t.open("&chat=wa-1:anna");
    await t.waitFor(`document.querySelector('textarea')`);
    const add = (files: string) => t.ev(`(() => { const b=Uint8Array.from(atob('${PNG}'),c=>c.charCodeAt(0)); const dt = new DataTransfer(); ${files}
      const inp = document.querySelector('form.composer input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await add(`dt.items.add(new File([b], 'a.png', { type: 'image/png' })); dt.items.add(new File([b], 'b.png', { type: 'image/png' }));`);
    await t.ok("two pictures waiting", `document.querySelectorAll('.pend').length === 2`);
    await t.not("no toggle for two pictures", `document.querySelector('[data-act="view-once"]')`);
    await t.ev(`document.querySelectorAll('.pend .icon')[1].click()`);
    await t.ok("the toggle for one picture", `!!document.querySelector('[data-act="view-once"]')`);
    await t.ev(`document.querySelector('[data-act="view-once"]').click()`);
    await t.typeIn("only once");
    await t.ev(`document.querySelector('form.composer').requestSubmit()`);
    await t.ok("the text went out on its own after the view-once photo", `window.__lastSend?.text === 'only once' && !window.__lastSend.attachments`);
    await t.ok("the photo went out as view-once without a caption", `(window.__mockSendLog||[]).length >= 2 && [...document.querySelectorAll('.messages .msg.mine .viewonce[data-viewonce="sent"]')].length === 1`);
    await t.not("my view-once photo is not shown as a picture", `[...document.querySelectorAll('.messages .msg.mine')].some(m=>m.querySelector('.viewonce') && m.querySelector('img'))`);
    await t.not("toggle reset", `document.querySelector('[data-act="view-once"]')`);
  }),
];

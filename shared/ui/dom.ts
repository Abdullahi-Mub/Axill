type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Makes an element. Text is always set as text, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value as EventListener);
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child) element.append(child);
  return element;
}

export function field(label: string, props: Props, hint?: string): { row: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { autocomplete: 'off', spellcheck: 'false', ...props });
  const row = h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
  return { row, input };
}

/** Groups a long address into fours, so two screens can be compared by eye. */
export function addressText(address: string): HTMLElement {
  return h('span', { class: 'address' }, ...address.match(/.{1,4}/g)!.map((group) => h('span', {}, group)));
}

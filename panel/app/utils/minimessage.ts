// A small MiniMessage -> HTML converter for previews (colors, hex, gradients (first color), bold, italic,
// underlined, strikethrough, newlines). Not complete – the server renders the real thing.
const NAMED: Record<string, string> = {
  black: '#000000', dark_blue: '#0000aa', dark_green: '#00aa00', dark_aqua: '#00aaaa', dark_red: '#aa0000', dark_purple: '#aa00aa',
  gold: '#ffaa00', gray: '#aaaaaa', grey: '#aaaaaa', dark_gray: '#555555', dark_grey: '#555555', blue: '#5555ff', green: '#55ff55',
  aqua: '#55ffff', red: '#ff5555', light_purple: '#ff55ff', yellow: '#ffff55', white: '#ffffff'
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** Only real colors get into the style attribute (never text from a tag argument). */
const color = (c: string): string | null => NAMED[c.toLowerCase()] || (/^#[0-9a-f]{6}$/i.test(c) ? c : null)
const TAG_PLACEHOLDER = '\u2039' // placeholder values are text: "<" in them is shown as "‹", never parsed as a tag

export function miniMessageToHtml (input: string, values: Record<string, string> = {}): string {
  const text = String(input || '').replace(/\{([a-z0-9_]+)\}/g, (m, k) => (k in values ? String(values[k]).replace(/</g, TAG_PLACEHOLDER) : m)).replace(/\\n/g, '\n')
  let html = ''
  const stack: string[] = []
  const re = /<(\/?)([#a-z_:0-9!]+)(?::[^>]*)?>|([^<]+)|(<)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m[3] !== undefined || m[4] !== undefined) { html += esc(m[3] ?? m[4]!).replace(/\n/g, '<br>'); continue }
    const closing = m[1] === '/'
    const full = m[0].slice(closing ? 2 : 1, -1)
    const name = (full.split(':')[0] || '').toLowerCase()
    if (name === 'newline' || name === 'br') { html += '<br>'; continue }
    if (name === 'reset') { while (stack.length) { stack.pop(); html += '</span>' } continue }
    if (closing) { if (stack.length) { stack.pop(); html += '</span>' } continue }
    let style = ''
    const arg = color(name.startsWith('#') ? name : name in NAMED ? name : (full.split(':')[1] || (name === 'rainbow' ? '#ff5555' : '')))
    if (name.startsWith('#') || name in NAMED || ['color', 'c', 'colour', 'gradient', 'rainbow'].includes(name)) { if (!arg) continue; style = `color:${arg}` }
    else if (name === 'bold' || name === 'b') style = 'font-weight:700'
    else if (name === 'italic' || name === 'i' || name === 'em') style = 'font-style:italic'
    else if (name === 'underlined' || name === 'u') style = 'text-decoration:underline'
    else if (name === 'strikethrough' || name === 'st') style = 'text-decoration:line-through'
    else continue
    stack.push(name)
    html += `<span style="${style}">`
  }
  while (stack.length) { stack.pop(); html += '</span>' }
  return html
}

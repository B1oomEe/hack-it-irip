/**
 * Запреты дизайн-системы (спека §1, Global Constraints плана), проверяемые по исходникам:
 * нативные контролы, подчёркнутые ссылки-навигация, красный выбор, сырые размеры шрифта.
 * Читает все `src/**\/*.tsx`, кроме тестов; комментарии не считаются.
 */

const RAW = import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

/** Код без комментариев: `/* … *\/`, `{/* … *\/}` и `// …` (кроме `://` в адресах). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const FILES = Object.entries(RAW).map(([path, src]) => ({ path: path.replace(/^\.\.\//, ''), code: stripComments(src) }))

/** Строка `path:line: фрагмент` для каждого совпадения `re` (флаг `g`). */
function hits(re: RegExp, files = FILES): string[] {
  const out: string[] = []
  for (const { path, code } of files) {
    for (const m of code.matchAll(re)) {
      const line = code.slice(0, m.index).split('\n').length
      out.push(`${path}:${line}: ${m[0].replace(/\s+/g, ' ').slice(0, 80)}`)
    }
  }
  return out
}

/** Открывающие JSX-теги `<Name …>` целиком: до `>` вне фигурных скобок и строк. */
function openingTags(code: string, name: string): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = []
  const re = new RegExp(`<${name}(?=[\\s>/])`, 'g')
  for (const m of code.matchAll(re)) {
    let depth = 0
    let quote: string | null = null
    let i = m.index + m[0].length
    for (; i < code.length; i++) {
      const c = code[i]
      if (quote) {
        if (c === quote) quote = null
      } else if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) break
    }
    out.push({ at: m.index, text: code.slice(m.index, i + 1) })
  }
  return out
}

/** Тело функции `function name` / `export function name` — до следующего объявления верхнего уровня. */
function fnSource(code: string, name: string): string {
  const at = code.search(new RegExp(`^(?:export )?(?:default )?function ${name}\\b`, 'm'))
  if (at < 0) throw new Error(`нет функции ${name}`)
  const rest = code.slice(at + 1)
  const end = rest.search(/^(?:export |function |const |type |\/\*\*)/m)
  return end < 0 ? code.slice(at) : code.slice(at, at + 1 + end)
}

function file(path: string): string {
  const f = FILES.find((x) => x.path === path)
  if (!f) throw new Error(`нет файла ${path}`)
  return f.code
}

test('scans_all_sources', () => {
  // защита от пустого glob: тесты ниже иначе прошли бы вхолостую
  expect(FILES.length).toBeGreaterThan(40)
  expect(FILES.some((f) => f.path === 'components/pickers.tsx')).toBe(true)
  expect(FILES.some((f) => f.path.endsWith('.test.tsx'))).toBe(false)
})

test('no_native_select_date_number_radio', () => {
  expect(hits(/<select\b/g)).toEqual([])
  expect(hits(/\btype=(?:\{\s*)?["'`](?:date|datetime-local|number|radio|time|month|week)["'`]/g)).toEqual([])
})

test('no_underlined_nav_links', () => {
  const out: string[] = []
  for (const { path, code } of FILES) {
    for (const name of ['Link', 'NavLink', 'PressLink', 'RowLink', 'MotionLink']) {
      for (const tag of openingTags(code, name)) {
        if (/(?<![-\w])underline(?![-\w])|(?<![-\w])underline-offset/.test(tag.text)) {
          out.push(`${path}:${code.slice(0, tag.at).split('\n').length}: <${name}> с underline`)
        }
      }
    }
  }
  expect(out).toEqual([])
})

test('no_hot_or_accent_selection', () => {
  // тона «hot» больше нет: срочное — deadline, выбранное — не красное
  expect(hits(/\btone=(?:\{\s*)?["']hot["']|\btone:\s*["']hot["']|\bhot:\s*["']/g)).toEqual([])
  const selection = [
    ['components/ui.tsx', 'Segmented'],
    ['components/ui.tsx', 'Check'],
    ['components/TabBar.tsx', 'TabBar'],
  ] as const
  for (const [path, name] of selection) {
    const src = fnSource(file(path), name)
    expect(src.match(/\b(?:bg|text|border|outline|ring|fill|stroke)-(?:accent|action)[\w-]*/g) ?? [], `${name}`).toEqual([])
  }
})

test('no_raw_font_sizes', () => {
  const pages = FILES.filter((f) => f.path.startsWith('pages/'))
  expect(pages.length).toBeGreaterThan(10)
  expect(hits(/\btext-\[\d+(?:\.\d+)?(?:px|rem|em)\]/g, pages)).toEqual([])
})

import path from 'node:path'
// TypeScript 7 no longer exports the legacy AST API. This alias is parser-only.
import ts from 'typescript-parser'

const normalize = (value: string): string => value.replaceAll('\\', '/')
const moduleName = (file: string): string | undefined =>
  file.match(/^src\/main\/modules\/([^/]+)\//)?.[1]
const featureName = (file: string): string | undefined =>
  file.match(/^src\/renderer\/src\/features\/([^/]+)\//)?.[1]

// Existing IO adapters are explicit exceptions, not a naming convention.
const ioAdapters = new Set([
  'src/main/modules/library/scanner.ts',
  'src/main/modules/library/settings.ts',
  // M5 (0074): writes only <source folder>/.lingo-craft/library.json.
  'src/main/modules/library/folder.ts',
  // M5 (0081): copies chosen files into <source folder>/导入的资料, never overwriting.
  'src/main/modules/library/import.ts'
])
export const isSourceFile = (file: string): boolean => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)

export function importViolation(sourceFile: string, specifier: string): string | null {
  const source = normalize(sourceFile)
  if (!source.startsWith('src/')) return null
  if (/^@supabase\/(auth-js|realtime-js)(\/|$)/.test(specifier))
    return '应用不使用 Supabase 登录或实时客户端'
  const rendererAlias = specifier.startsWith('@/') && source.startsWith('src/renderer/')
  const local = specifier.startsWith('.') || rendererAlias
  const target = rendererAlias
    ? normalize(path.posix.normalize('src/renderer/src/' + specifier.slice(2)))
    : local
      ? normalize(
          path.posix.normalize(path.posix.join(path.posix.dirname(source), normalize(specifier)))
        )
      : specifier
  if (local && !(target + '/').startsWith('src/'))
    return '生产代码不得导入 tests、scripts 或仓库外文件'
  if (source.startsWith('src/shared/')) {
    return local && (target + '/').startsWith('src/shared/contracts/')
      ? null
      : '共享契约只能依赖其他共享契约'
  }
  if (source.startsWith('src/preload/')) {
    return (local &&
      ((target + '/').startsWith('src/preload/') ||
        (target + '/').startsWith('src/shared/contracts/'))) ||
      specifier === 'electron'
      ? null
      : '预加载只能依赖 Electron、预加载内部和共享契约'
  }
  if (source.startsWith('src/renderer/')) {
    if (
      source.startsWith('src/renderer/src/i18n/') &&
      !local &&
      !['react', 'react/jsx-runtime'].includes(specifier)
    )
      return '界面语言层的外部运行依赖只允许 React'
    if (!local && ['react-markdown', 'remark-gfm', 'unified', 'remark-parse'].includes(specifier))
      return source.startsWith('src/renderer/src/features/assistant/')
        ? null
        : 'Markdown 依赖只允许在助手模块内使用'
    // M3: the note editor (verified by test:editor) is confined to the notes feature.
    if (!local && specifier.startsWith('@tiptap/'))
      return source.startsWith('src/renderer/src/features/notes/') &&
        [
          '@tiptap/core',
          '@tiptap/starter-kit',
          '@tiptap/extension-unique-id',
          '@tiptap/extension-table',
          '@tiptap/pm/model'
        ].includes(specifier)
        ? null
        : '编辑器依赖只允许在笔记功能内使用，且只限已验证的包'
    // 0083: pdf.js is loaded in one file of the reader feature, by these entries only.
    if (!local && specifier.startsWith('pdfjs-dist'))
      return source === 'src/renderer/src/features/reader/pdf.ts' &&
        [
          'pdfjs-dist',
          'pdfjs-dist/web/pdf_viewer.mjs',
          'pdfjs-dist/web/pdf_viewer.css',
          'pdfjs-dist/build/pdf.worker.min.mjs?url'
        ].includes(specifier)
        ? null
        : 'PDF 显示库只允许在阅读功能的 pdf.ts 中使用，且只限已验证的入口'
    if (!local)
      return [
        'react',
        'react-dom/client',
        'react/jsx-runtime',
        'radix-ui',
        'lucide-react',
        'class-variance-authority',
        'clsx',
        'tailwind-merge',
        'react-resizable-panels'
      ].includes(specifier)
        ? null
        : '界面不允许此运行时依赖（新 UI 依赖需明确加入规则）'
    if ((target + '/').startsWith('src/shared/contracts/')) return null
    if (!(target + '/').startsWith('src/renderer/')) return '界面不得导入主进程或预加载实现'
    if (
      source.startsWith('src/renderer/src/theme/') &&
      !(target + '/').startsWith('src/renderer/src/theme/')
    )
      return '主题状态层不得依赖 UI、应用或功能页面'
    const sourceFeature = featureName(source)
    const targetFeature = featureName(target + '/')
    if (
      source.startsWith('src/renderer/src/i18n/') &&
      !(target + '/').startsWith('src/renderer/src/i18n/')
    )
      return '界面语言层只依赖自身和共享通信类型'
    if (
      source.startsWith('src/renderer/src/ui/') &&
      ((target + '/').startsWith('src/renderer/src/app/') || targetFeature)
    )
      return '公共 UI 不得依赖应用外壳或功能页面'
    if (sourceFeature && (target + '/').startsWith('src/renderer/src/app/'))
      return '功能页面不得反向依赖应用外壳'
    if (sourceFeature && targetFeature && sourceFeature !== targetFeature)
      return '功能模块之间不得直接导入，由应用组装'
    if (
      targetFeature &&
      sourceFeature !== targetFeature &&
      !new RegExp(`/features/${targetFeature}(?:/index(?:\\.tsx?)?)?$`).test(target)
    )
      return '外部只能使用功能模块公开入口'
    return null
  }
  if (source.startsWith('src/main/')) {
    const sourceModule = moduleName(source)
    const useCase = source.startsWith('src/main/use-cases/')
    const runtime = source.startsWith('src/main/runtime/')
    const database = source.startsWith('src/main/database/')
    if (runtime && !local && !specifier.startsWith('node:'))
      return '原生执行适配只依赖 Node 内置模块，不直接依赖 Electron 或第三方运行时'
    if (database && !local && !specifier.startsWith('node:'))
      return '本机数据库适配只依赖 Node 内置模块（node:sqlite 等），不直接依赖 Electron 或第三方运行时'
    if (useCase && !local) return '应用用例只依赖公开领域端口和注入接口，不直接访问 IO 或 Electron'
    if (!local) {
      if (specifier.startsWith('node:')) {
        return sourceModule && !ioAdapters.has(source) ? '业务服务通过注入接口访问 IO' : null
      }
      // 0087: the FSRS library is used only by the scheduler wrapper.
      if (specifier === 'kuromoji')
        return source === 'src/main/japanese/tokenizer.ts'
          ? null
          : '日语分词库只允许在 main/japanese/tokenizer.ts 适配器中使用'
      if (specifier === 'ts-fsrs')
        return source === 'src/main/modules/review/scheduler.ts'
          ? null
          : 'FSRS 库只允许在 modules/review/scheduler.ts 中使用'
      // 0093: Anthropic's official SDK is used only by the Claude API wrapper.
      if (specifier === '@anthropic-ai/sdk' || specifier.startsWith('@anthropic-ai/sdk/'))
        return source === 'src/main/ai/anthropic.ts'
          ? null
          : 'Anthropic SDK 只允许在 src/main/ai/anthropic.ts 中使用'
      // 0085: the MDict parser is used only by its wrapper, which fixes its known gaps.
      if (specifier === 'js-mdict')
        return source === 'src/main/dictionaries/mdict-file.ts'
          ? null
          : 'MDict 解析库只允许在 dictionaries/mdict-file.ts 中使用'
      // 0084: the streaming XML parser is used only by the JMdict reader.
      if (specifier === 'sax')
        return source === 'src/main/modules/language-pack/jmdict.ts'
          ? null
          : 'XML 解析库只允许在 JMdict 读取器中使用'
      // 0136, package 4: calls of Windows that Electron does not have.
      if (specifier === 'koffi')
        return source === 'src/main/windows-native.ts' || source === 'src/main/drive/windows.ts'
          ? null
          : 'Koffi 只允许在 src/main/windows-native.ts 和 src/main/drive/windows.ts 中使用'
      // The files of a program as they are: to node:fs in Electron, app.asar is a folder.
      if (specifier === 'original-fs')
        return source === 'src/main/update/disk.ts'
          ? null
          : 'original-fs 只允许在 src/main/update/disk.ts 中使用'
      return specifier === 'electron' && !sourceModule
        ? null
        : '业务模块不依赖 Electron；新增外部依赖需明确评审'
    }
    if ((target + '/').startsWith('src/shared/contracts/')) return null
    if (!(target + '/').startsWith('src/main/')) return '主进程不得导入界面或预加载实现'
    if (
      runtime &&
      !(target + '/').startsWith('src/main/runtime/') &&
      !(target + '/').startsWith('src/main/use-cases/')
    )
      return '原生执行适配只实现注入端口，不反向依赖业务、宿主或 IPC'
    if (
      !runtime &&
      (target + '/').startsWith('src/main/runtime/') &&
      !/\/runtime(?:\/index(?:\.[cm]?[jt]s)?)?$/.test(target)
    )
      return '宿主只能使用原生执行适配公开入口'
    const targetModule = moduleName(target + '/')
    if (
      database &&
      !/^src\/main\/folder(\/(index|forms|settle))?$/.test(target) &&
      target !== 'src/main/drive/windows' &&
      !targetModule &&
      !(target + '/').startsWith('src/main/database/') &&
      !(target + '/').startsWith('src/main/use-cases/')
    )
      return '数据库适配只组合用例和领域公开入口，不反向依赖宿主、IPC 或运行时'
    if (
      !database &&
      (target + '/').startsWith('src/main/database/') &&
      !/\/database(?:\/index(?:\.[cm]?[jt]s)?)?$/.test(target)
    )
      return '宿主只能使用数据库公开入口；线程入口由构建配置加载'
    if (useCase && !targetModule && !(target + '/').startsWith('src/main/use-cases/'))
      return '应用用例不得反向依赖宿主、IPC 或存储实现'
    // What an entry of a listing is in the folder of a cloud drive (0136, package 4b).
    if (target === 'src/main/cloud-entry' && ioAdapters.has(source)) return null
    if (sourceModule && sourceModule !== targetModule) return '业务模块不得依赖宿主或其他模块内部'
    if (
      sourceModule &&
      !ioAdapters.has(source) &&
      source !== `src/main/modules/${sourceModule}/index.ts`
    ) {
      const resolved = target.replace(/\/$/, '').replace(/\.(?:[cm]?[jt]s|[jt]sx)$/, '')
      if (
        [...ioAdapters].some((adapter) => adapter.slice(0, -3) === resolved) ||
        resolved === `src/main/modules/${sourceModule}` ||
        resolved === `src/main/modules/${sourceModule}/index`
      )
        return '业务核心不得导入 IO 适配器或组装公开入口'
    }
    if (
      targetModule &&
      sourceModule !== targetModule &&
      !new RegExp(`/modules/${targetModule}(?:/index(?:\\.ts)?)?$`).test(target)
    )
      return '宿主只能使用业务模块公开入口'
    return null
  }
  return '未分类的 src 路径，请先定义其架构边界'
}

export function importsIn(file: string, content: string): { specifier: string; line: number }[] {
  const source = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const imports: { specifier: string; line: number }[] = []
  function add(node: ts.Node, argument: ts.Node | undefined): void {
    imports.push({
      specifier: argument && ts.isStringLiteralLike(argument) ? argument.text : '<dynamic>',
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    })
  }
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) add(node, node.moduleSpecifier)
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
        // createRequire(__filename)('…')
        (ts.isCallExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'createRequire'))
    )
      add(node, node.arguments[0])
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      add(node, node.moduleReference.expression)
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(node, node.argument.literal)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return imports
}

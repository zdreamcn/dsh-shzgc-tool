// client bundle 注册 id：必须与 package.json 的 name 完全一致，否则 client-modules 无法映射模块。
const packageId = 'shzgczyjsxy-tool'
const buildMode = process.env.NODE_ENV ?? 'production'

export default [
  {
    entry: ['src/index.ts', 'src/session-title-plugin.ts'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2022',
    dts: true,
    clean: false,
  },
  {
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2022',
    // React 由 DSH 的客户端模块表提供；内联会生成第二份 React 实例，导致 Hooks 失效。
    deps: {
      neverBundle: ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
      // flatpickr 用正则匹配整个包（含子路径 flatpickr/dist/l10n/zh.js）。
      // 只写 'flatpickr' 只匹配主包名，zh.js 会被当成外部依赖 → 浏览器加载时 import failed。
      //
      // marked 同理：DSH Web 启动器的静态模块表里只有 react / react-dom /
      // primitives，其它一律必须内联进 client bundle。否则产物里会出现
      // `require("marked")`，浏览器里 import failed
      //（断言 `client-module-contract.assert.ts` 会拦）。
      alwaysBundle: ['lucide-react', /^flatpickr/, 'marked'],
      onlyBundle: ['lucide-react', /^flatpickr/, 'marked'],
    },
    // CJS 根入口会带入全部图标；固定到 ESM 入口以保留摇树优化。
    alias: {
      'lucide-react': 'lucide-react/dist/esm/lucide-react.mjs',
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(buildMode),
      'import.meta.env.MODE': JSON.stringify(buildMode),
      'import.meta.env': JSON.stringify({ MODE: buildMode }),
    },
    dts: false,
    clean: false,
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(packageId)}, factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
]

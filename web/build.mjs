import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('.', import.meta.url));
const src = resolve(root, 'src');
const omc = resolve(src, 'omc');
const license = await readFile(resolve(omc, 'LICENSE'), 'utf8');
const banner = `/*! Oh My CPA component snapshot (v0.4.22)\n${license.trim()}\n*/`;
const css = new Map(await Promise.all(['omc/omc.css', 'overview.css'].map(async file => [file, await readFile(resolve(src, file), 'utf8')])));
const compiler = await compile(css.get('omc/omc.css'), { base: root, onDependency() {} });
const candidates = new Scanner({ sources: [{ base: src, pattern: '**/*.{tsx,ts,js}', negated: false }] }).scan();
css.set('omc/omc.css', compiler.build(candidates));

const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  metafile: true,
  entryPoints: ['src/main.tsx'],
  outfile: 'app.js',
  write: false,
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  charset: 'utf8',
  jsx: 'automatic',
  tsconfig: 'tsconfig.json',
  legalComments: 'eof',
  banner: { js: banner, css: banner },
  plugins: [{
    name: 'compile-omc-css',
    setup(build) {
      for (const [file, contents] of css) {
        const literal = resolve(src, file);
        build.onLoad({ filter: /\.css$/ }, args => args.path === literal ? { contents, loader: 'css', resolveDir: src } : undefined);
      }
    },
  }],
});
// Collect the license of each dependency that contributed to the JS bundle, plus Tailwind CSS.
const bundled = new Set(['node_modules/tailwindcss']);
for (const input of Object.keys(metafile.inputs)) {
  const match = input.match(/(?:^|\/)(node_modules\/(?:@[^/]+\/)?[^/]+)\//g);
  if (match) bundled.add(match.at(-1).replace(/^\//, '').replace(/\/$/, ''));
}
const packageNotices = await Promise.all([...bundled].sort().map(async folder => {
  const names = (await readdir(resolve(root, folder))).filter(name => /^(license|notice)(?:\.|$)/i.test(name)).sort();
  if (!names.length) throw new Error(`Missing license notice in ${folder}`);
  return Promise.all(names.map(async name => `${folder}/${name}\n${(await readFile(resolve(root, folder, name), 'utf8')).trim()}`));
}));
// The native plugin and the UI ship as a single shared library.
const yamlNotice = await readFile(resolve(root, '../third_party/go-yaml.txt'), 'utf8');
packageNotices.push([yamlNotice.replaceAll('\r\n', '\n').trim()]);
const notices = `\n/*! Bundled dependency notices\n${packageNotices.flat().join('\n\n').replaceAll('*/', '* /')}\n*/\n`;
for (const output of outputFiles) {
  const filename = output.path.endsWith('.css') ? 'style.css' : 'app.js';
  const text = output.text + (filename === 'app.js' ? notices : '');
  await writeFile(resolve(root, filename), text);
  console.log(`${filename}: ${Math.ceil(output.contents.length / 1024)} KiB`);
}

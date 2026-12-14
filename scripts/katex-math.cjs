'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createMarkedMathExtensions } = require('../lib/katex-math.cjs');

hexo.extend.filter.register('marked:extensions', function (extensions) {
  extensions.push(...createMarkedMathExtensions());
  return extensions;
});

hexo.extend.generator.register('katex-assets', function () {
  const katexDist = path.dirname(require.resolve('katex/dist/katex.min.css'));
  const assets = [
    {
      path: 'vendor/katex/katex.min.css',
      data: () => fs.createReadStream(path.join(katexDist, 'katex.min.css')),
    },
  ];

  const fontsDir = path.join(katexDist, 'fonts');
  for (const name of fs.readdirSync(fontsDir)) {
    const filePath = path.join(fontsDir, name);
    if (!fs.statSync(filePath).isFile()) continue;
    assets.push({
      path: `vendor/katex/fonts/${name}`,
      data: () => fs.createReadStream(filePath),
    });
  }

  return assets;
});

/* global hexo */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
// Resolve through the existing generator's dependency, including nested installs.
const pagination = createRequire(require.resolve('hexo-generator-index'))('hexo-pagination');
const { sectionOf } = require('../lib/content.cjs');

hexo.extend.helper.register('content_section', sectionOf);
hexo.extend.helper.register('section_label', post => ({ blog: '博客', knowledge: '知识库', diary: '日记' })[sectionOf(post)]);

hexo.extend.filter.register('theme_inject', function (injects) {
  injects.header.file('default', path.join(hexo.base_dir, 'views', 'personal-header.ejs'));
});

// Register after Fluid loads so npm upgrades never overwrite our templates/generator.
hexo.extend.filter.register('before_generate', function () {
  const directory = path.join(hexo.base_dir, 'views');
  for (const name of fs.readdirSync(directory)) {
    hexo.theme.setView(name, fs.readFileSync(path.join(directory, name), 'utf8'));
  }
  hexo.extend.generator.register('index', function (locals) {
    const personal = locals.data.personal;
    for (const key of ['projects','recent_focus']) personal[key].sort((a,b)=>(a.order || 0)-(b.order || 0));
    const registry=require('../lib/lifecycle.cjs').validateRegistry(locals.data['content-lifecycle'] || {});
    const posts = locals.posts.sort('-date');
    const all = posts.toArray();
    if (all.some(post => sectionOf(post) === 'diary' || /^_posts\/(?:diary|日记)\//.test(post.source))) {
      throw new Error('日记须通过私密工作台管理，不能进入公开站点构建。');
    }
    const grouped = Object.fromEntries(['blog', 'knowledge', 'diary'].map(section => [section, posts.filter(post => sectionOf(post) === section)]));
    const common = { personal, grouped, personal_site: true, banner_img_height: 32 };
    const page = (route, title, layout, extra = {}) => ({
      path: route + 'index.html', layout, data: { ...common, title, ...extra }
    });
    const eligible = all.filter(post => !post.archive && post.home !== false && !(personal.home_exclude || []).includes(post.source.replace(/^_posts\//, '')));
    const featuredNonDiary = eligible.filter(post => sectionOf(post) !== 'diary').slice(0, 2);
    const chosen = new Set(featuredNonDiary.map(post => post.path));
    const recent = [...featuredNonDiary, ...eligible.filter(post => !chosen.has(post.path)).slice(0, 4 - featuredNonDiary.length)].sort((a, b) => b.date - a.date);
    const routes = [page('', '个人空间', 'personal-home', {
      is_personal_home: true,
      recent
    }), page('projects/', '项目', 'personal-projects'), page('knowledge/', '知识库', 'personal-knowledge'),
      page('diary/', '日记', 'personal-list', { section: 'diary' })];
    for (const [section, title, perPage] of [['blog', '博客', 10]]) {
      const pages = pagination(section + '/', grouped[section], {
        perPage, layout: 'personal-list', format: 'page/%d/',
        data: { ...common, title, section }
      });
      routes.push(...(pages.length ? pages : [page(section + '/', title, 'personal-list', {
        section, posts: grouped[section], total: 1
      })]));
    }
    const normalizeUrl = url => decodeURIComponent(String(url || '')).replace(/^\/+/, '/').replace(/(?:\/index\.html|\/)+$/, '');
    for (const project of personal.projects) {
      routes.push(page('projects/' + project.slug + '/', project.title, 'personal-project', {
        project, projectHtml: hexo.render.renderSync({text:project.body || '',engine:'md'}),
        logs: all.filter(post => post.categories.toArray().some(category => category.name === project.category) || (project.related_posts || []).some(url => normalizeUrl(url) === normalizeUrl('/' + post.path)))
      }));
    }
    for(const item of Object.values(registry)) {
      if(item.mode === 'trash') routes.push(page(decodeURIComponent(item.url).replace(/^\//,''), '内容已撤下', 'personal-withdrawn'));
    }
    // Retain legacy /page/2/ etc. with their original list and page size.
    const legacyPosts = locals.index_posts.sort(hexo.config.index_generator.order_by);
    legacyPosts.data.sort((a, b) => (b.sticky || 0) - (a.sticky || 0));
    routes.push(...pagination('', legacyPosts, {
      perPage: hexo.config.index_generator.per_page, layout: 'index', format: 'page/%d/',
      data: { __index: true }
    }).slice(1));
    return routes;
  });
});

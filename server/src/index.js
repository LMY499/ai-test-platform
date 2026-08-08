import express from 'express';
import fs from 'node:fs';
import { api } from './routes.js';
import { SHOTS_DIR, WEB_DIST } from './paths.js';
import { startScheduler } from './tasks.js';
import { config, isExposed, securityWarnings } from './config.js';
import './db.js';

const app = express();

/**
 * CORS：默认不下发任何跨域头（同源前端照常工作，跨站脚本无法调用）。
 * 只有显式配置 CORS_ORIGIN 时才按白名单放行。
 */
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allow = config.corsOrigins;
  if (allow.length && origin && (allow.includes('*') || allow.includes(origin))) {
    res.set('Access-Control-Allow-Origin', allow.includes('*') ? '*' : origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/**
 * 可选 Bearer Token 鉴权。设置了 API_TOKEN 才启用。
 * SSE(EventSource) 无法带自定义头，允许用 ?token= 查询参数兜底。
 */
if (config.apiToken) {
  app.use('/api', (req, res, next) => {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    const token = bearer || req.query.token || '';
    if (token !== config.apiToken) {
      return res.status(401).json({ ok: false, error: '未授权：缺少或错误的 API Token' });
    }
    next();
  });
}

// 用例设计支持上传页面截图 / 设计图（base64 内联，会被 base64 放大约 1/3），放宽 body 上限
app.use(express.json({ limit: '20mb' }));

app.use('/api', api);
app.use('/screenshots', express.static(SHOTS_DIR, { maxAge: '1h' }));

// 生产模式下直接托管构建产物
if (fs.existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST));
  app.get(/^(?!\/api|\/screenshots).*/, (_req, res) => res.sendFile(`${WEB_DIST}/index.html`));
}

app.use((err, _req, res, _next) => {
  res.status(500).json({ ok: false, error: err.message });
});

app.listen(config.port, config.host, () => {
  const shown = isExposed() ? config.host : 'localhost';
  console.log(`\n  Pathfinder AI 测试平台后端已启动  http://${shown}:${config.port}`);
  console.log(`  截图目录: ${SHOTS_DIR}`);
  if (config.apiToken) console.log('  API Token 鉴权：已启用');
  for (const w of securityWarnings()) console.log(`  ${w}`);
  console.log('');
  startScheduler();
});

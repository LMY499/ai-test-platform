/**
 * 运行时配置：全部来自环境变量，带安全默认值。
 *
 * 这个平台能通过 adb 直接操控真机（点击、输入、可选的任意 shell），
 * 所以默认必须是「只监听本机回环 + 不放开跨域」——否则同一网段的机器、
 * 甚至你浏览器里打开的任意网站，都能 POST 到本服务把你的手机点一遍。
 */

const truthy = (v) => v === '1' || v === 'true' || v === 'yes';

export const config = {
  // 默认只绑定回环地址。要在局域网里给别的机器用，显式设 HOST=0.0.0.0，
  // 并且强烈建议同时设 API_TOKEN。
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 8787),

  // 可选的 Bearer Token 鉴权。留空则不鉴权（仅在默认的回环绑定下才安全）。
  apiToken: (process.env.API_TOKEN || '').trim(),

  // 跨域来源白名单，逗号分隔。留空 = 不下发任何 CORS 头（同源可正常访问，
  // 跨站脚本无法调用本服务）。设 '*' 才放开所有来源（不推荐）。
  corsOrigins: (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  // 是否放开危险能力的额外确认（配合 DB 里的 allowShell 开关，双保险）
  allowShellEnv: truthy(process.env.ALLOW_SHELL || ''),
};

/** 是否绑定在对外可达的地址上 */
export const isExposed = () => !['127.0.0.1', 'localhost', '::1'].includes(config.host);

/** 启动时的安全自检提示（返回警告文本数组，供 index.js 打印） */
export function securityWarnings() {
  const warns = [];
  if (isExposed() && !config.apiToken) {
    warns.push(
      `⚠️  正在监听 ${config.host}（非回环地址）但未设置 API_TOKEN，` +
        `任何能访问本机端口的设备都能操控你连接的手机。请设置 API_TOKEN 环境变量。`
    );
  }
  if (config.corsOrigins.includes('*')) {
    warns.push('⚠️  CORS_ORIGIN=* 已放开所有跨域来源，任意网站都可调用本服务，仅建议在隔离环境使用。');
  }
  return warns;
}

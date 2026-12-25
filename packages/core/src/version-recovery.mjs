// Only a dotted release number may be interpolated into recovery instructions.
export function safeVersion(value) {
  return typeof value === 'string' && /^v?\d+\.\d+\.\d+$/i.test(value) && value.length <= 24
    ? value.replace(/^v/i, '') : '';
}

export function manualRecoveryGuide(rawMinimum) {
  const minimum = safeVersion(rawMinimum);
  return '同步因版本要求暂停。' + (minimum ? '家庭最低版本 v' + minimum + '。' : '') +
    '请在目标设备运行 agy-family --version 核对版本，确认后运行 agy-family sync --update。旧版不支持该参数时，在原源码目录执行 git pull --ff-only 和 npm install -g .，再运行 agy-family sync。';
}

const fileName = /^[a-z0-9][a-z0-9-]{0,79}\.png$/;

export function schoolArtworkPath(ref) {
  return typeof ref === 'string' && fileName.test(ref) ? `/school-art/${ref}` : '';
}

export function schoolArtworkError(artwork) {
  if (!artwork || typeof artwork !== 'object' || Array.isArray(artwork)) return '插畫資料格式無效';
  if (
    Object.keys(artwork).some(
      (key) => !['image_ref', 'alt', 'caption', 'focal_x', 'focal_y'].includes(key),
    )
  )
    return '插畫含有未知欄位';
  if (!schoolArtworkPath(artwork.image_ref)) return '請填寫已收錄的 PNG 檔名';
  if (typeof artwork.alt !== 'string' || !artwork.alt.trim() || artwork.alt.length > 160)
    return '請填寫 160 字以內的替代文字';
  if ('caption' in artwork && (typeof artwork.caption !== 'string' || artwork.caption.length > 240))
    return '圖說須為 240 字以內的文字';
  for (const key of ['focal_x', 'focal_y']) {
    const value = artwork[key];
    if (key in artwork && (!Number.isInteger(value) || value < 0 || value > 100))
      return '裁切焦點必須為 0 至 100 的整數';
  }
  return '';
}

export function mountSchoolArtwork(target, artwork, { decorative = false, onStatus } = {}) {
  const src = schoolArtworkPath(artwork?.image_ref);
  if (!src) return;
  const image = target.ownerDocument.createElement('img');
  image.className = 'school-artwork';
  image.alt = decorative ? '' : (artwork.alt ?? '');
  if (decorative) image.loading = 'lazy';
  const focus = (value) => (Number.isInteger(value) && value >= 0 && value <= 100 ? value : 50);
  image.style.objectPosition = `${focus(artwork.focal_x)}% ${focus(artwork.focal_y)}%`;
  image.decoding = 'async';
  image.addEventListener(
    'error',
    () => {
      image.remove();
      onStatus?.(false);
    },
    { once: true },
  );
  if (onStatus) image.addEventListener('load', () => onStatus(true), { once: true });
  target.prepend(image);
  image.src = src;
  return image;
}

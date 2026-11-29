// Telefon numarası normalleştirme ve doğrulama (WhatsApp Cloud API: yalnızca rakam + ülke kodu)
// Dönüş: { phone, valid, changed, reason }
function normalizePhone(raw) {
  const original = (raw === undefined || raw === null) ? '' : String(raw).trim();
  if (!original) return { phone: '', valid: false, changed: false, reason: 'Numara boş' };

  let d = original.replace(/\D/g, '');           // sadece rakam
  if (d.startsWith('00')) d = d.slice(2);        // 0090... -> 90...

  if (d.length === 11 && d.startsWith('0')) d = '90' + d.slice(1);   // 0532 123 45 67
  else if (d.length === 10 && d.startsWith('5')) d = '90' + d;       // 532 123 45 67

  let valid = true, reason = '';
  if (d.startsWith('90')) {
    if (d.length !== 12) { valid = false; reason = 'Türkiye numarası 12 haneli olmalı (90 + 10 hane)'; }
    else if (d[2] !== '5') { valid = false; reason = 'Cep telefonu değil (sabit hat WhatsApp\'a gönderilemez)'; }
  } else if (d.length < 8 || d.length > 15) {
    valid = false; reason = 'Geçersiz uzunluk';
  } else if (d.startsWith('0')) {
    valid = false; reason = 'Ülke kodu eksik';
  }
  return { phone: d, valid, changed: d !== original, reason };
}

module.exports = { normalizePhone };

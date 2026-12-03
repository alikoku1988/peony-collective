// WhatsApp hata kodları → Türkçe açıklama
const MAP = {
  131049: 'Meta, hesap kalitesini korumak için bu kişiye pazarlama mesajı iletmedi (kişi bu tür mesajlara az yanıt veriyor).',
  131026: 'Mesaj iletilemedi: numara WhatsApp kullanmıyor, uygulama güncel değil ya da kişi yeni kullanım şartlarını kabul etmedi.',
  131050: 'Kişi işletmelerden pazarlama mesajı almayı kapatmış.',
  130472: 'Meta bu kişiyi pazarlama deneyine dahil etti, bu şablon ona gösterilmiyor.',
  131047: '24 saatlik pencere kapalı: kişi son 24 saatte yazmadığı için yalnızca şablon gönderilebilir.',
  131048: 'Spam şüphesi nedeniyle gönderim sınırlandı.',
  131056: 'Aynı kişiye çok hızlı mesaj gönderildi, kısa süre beklemek gerekiyor.',
  131051: 'Desteklenmeyen mesaj türü.',
  131053: 'Medya dosyası yüklenemedi.',
  132000: 'Şablondaki değişken sayısı uyuşmuyor.',
  132001: 'Şablon bulunamadı ya da bu dilde onaylı değil.',
  132005: 'Şablon metni çevrilemedi.',
  132007: 'Şablon WhatsApp politikasına aykırı bulundu.',
  132012: 'Şablon parametre biçimi hatalı.',
  132015: 'Şablon duraklatıldı (düşük kalite).',
  132016: 'Şablon kalıcı olarak devre dışı.',
  133010: 'Gönderen telefon numarası kayıtlı değil.',
  130429: 'Saniye başına gönderim sınırı aşıldı.',
  131031: 'Hesap kısıtlanmış ya da devre dışı.',
  190: 'Erişim anahtarı (token) geçersiz ya da süresi dolmuş.',
};
function explain(err) {
  if (!err) return '';
  const m = String(err).match(/^(\d{3,6})\b/);
  if (m && MAP[m[1]]) return MAP[m[1]];
  if (/Geçersiz numara/.test(err)) return 'Numara biçimi geçersiz.';
  return '';
}
function codeOf(err) { const m = String(err || '').match(/^(\d{3,6})\b/); return m ? m[1] : 'diğer'; }
module.exports = { explain, codeOf, MAP };

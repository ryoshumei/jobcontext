// The 47 prefectures of Japan as the prefecture condition (fields.mjs) accepts them: the name with its suffix, which is how the field build writes job_fields.prefectures and the table
// job_prefectures; the same without the suffix (東京, 大阪; 北海道 has none); and the English name. [canonical name, English name], north to south.
export const PREFECTURES = Object.freeze([
  ['北海道', 'Hokkaido'], ['青森県', 'Aomori'], ['岩手県', 'Iwate'], ['宮城県', 'Miyagi'], ['秋田県', 'Akita'], ['山形県', 'Yamagata'], ['福島県', 'Fukushima'],
  ['茨城県', 'Ibaraki'], ['栃木県', 'Tochigi'], ['群馬県', 'Gunma'], ['埼玉県', 'Saitama'], ['千葉県', 'Chiba'], ['東京都', 'Tokyo'], ['神奈川県', 'Kanagawa'],
  ['新潟県', 'Niigata'], ['富山県', 'Toyama'], ['石川県', 'Ishikawa'], ['福井県', 'Fukui'], ['山梨県', 'Yamanashi'], ['長野県', 'Nagano'], ['岐阜県', 'Gifu'], ['静岡県', 'Shizuoka'], ['愛知県', 'Aichi'],
  ['三重県', 'Mie'], ['滋賀県', 'Shiga'], ['京都府', 'Kyoto'], ['大阪府', 'Osaka'], ['兵庫県', 'Hyogo'], ['奈良県', 'Nara'], ['和歌山県', 'Wakayama'],
  ['鳥取県', 'Tottori'], ['島根県', 'Shimane'], ['岡山県', 'Okayama'], ['広島県', 'Hiroshima'], ['山口県', 'Yamaguchi'],
  ['徳島県', 'Tokushima'], ['香川県', 'Kagawa'], ['愛媛県', 'Ehime'], ['高知県', 'Kochi'],
  ['福岡県', 'Fukuoka'], ['佐賀県', 'Saga'], ['長崎県', 'Nagasaki'], ['熊本県', 'Kumamoto'], ['大分県', 'Oita'], ['宮崎県', 'Miyazaki'], ['鹿児島県', 'Kagoshima'], ['沖縄県', 'Okinawa'],
]);
export const NAMES = Object.freeze(PREFECTURES.map(([name]) => name));

// A name as it is compared: NFKC (full-width letters), no accents (Ōsaka, Hyōgo, Kōchi), lower case, single blanks, none at the ends.
const key = (text) => text.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const ENGLISH_SUFFIX = / prefecture$|-ken$|-fu$|-to$/;

const FORMS = new Map();
for (const [name, english] of PREFECTURES) {
  for (const form of [name, name === '北海道' ? name : name.slice(0, -1), english]) FORMS.set(key(form), name);
}
FORMS.set('gumma', '群馬県'); // the older spelling

// -> the canonical name of the prefecture that `given` names (with or without its suffix, or in English), or null: anything else, and anything that is not a text, is none
export function prefectureName(given) {
  if (typeof given !== 'string') return null;
  const text = key(given);
  return FORMS.get(text) ?? FORMS.get(text.replace(ENGLISH_SUFFIX, '')) ?? null;
}

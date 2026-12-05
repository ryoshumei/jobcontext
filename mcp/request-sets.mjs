// Test data for the guard on the requests of search_by_meaning (request-guard.mjs; not a test file: the name keeps `node --test` from running it). Two sets, both made up:
//   NORMAL_REQUESTS   what a model writes when it describes the job to find in a sentence: Japanese, Chinese and English, with the numbers and dates such requests really hold (years of
//                     experience, a salary floor, the class of graduation, a start in April). None may be refused: the false refusal of a request is a person who gets no search.
//   RESUME_FRAGMENTS  what the guard is for: pieces of a resume that fit in 200 characters and 3 lines (a longer text is refused by length alone), in the three languages, in the ways a resume is
//                     written: labelled personal details, a birth date, a career of dated periods, a school, an employer after an employer. None may pass.
// No person is real: the names are the ones that every form shows as an example, the employers are made up.

const HAND_WRITTEN = [
  // Japanese: the work, the place, what is asked
  '経理 月次決算 東京 リモート可',
  '法人営業 新規開拓 大阪 年収600万円以上',
  'バックエンドエンジニア Python AWS リモートワーク',
  'データアナリスト SQL 分析基盤 東京または大阪',
  '施工管理 建築 現場監督 経験3年以上',
  '看護師 常勤 夜勤なし 福岡',
  '人事 採用担当 中途採用 新卒採用 経験2年',
  '第二新卒歓迎 IT未経験 エンジニア職 研修充実',
  '27卒 総合職 技術系 製造業 2027年4月入社',
  '2027年卒 エンジニア 内定直結のインターン',
  'プロダクトマネージャー BtoB SaaS 英語を使う仕事',
  '経理 簿記2級 決算 IFRS 英語 外資系',
  'ブランクあり 時短勤務 一般事務 東京 在宅',
  '機械学習エンジニア 自然言語処理 研究開発 リモート可 年収800万以上',
  'インフラエンジニア Kubernetes Terraform SRE',
  'カスタマーサクセス SaaS 顧客対応 英語不要',
  '総務 法務 コンプライアンス 上場企業 管理部門',
  '製造業 品質保証 ISO 生産技術 愛知県',
  'ビザサポートあり 外国人歓迎 エンジニア 英語環境',
  '事務職 年間休日125日以上 土日祝休み 転勤なし',
  '営業企画 データ分析 経営企画 戦略 コンサル出身歓迎',
  'UI/UXデザイナー Figma 自社サービス フルリモート',
  'IT未経験 研修あり 正社員 30代 転職',
  'SES以外 自社開発 Webエンジニア Ruby on Rails',
  'ネットワークエンジニア CCNA 運用保守 夜勤なし',
  '薬剤師 調剤薬局 病院 年収500万以上 神奈川',
  '物流 倉庫管理 正社員 埼玉 夜勤なし',
  'ホテル フロント 英語 中国語 観光 京都',
  '履歴書不要 即日面接 営業職',
  '学歴不問 未経験歓迎 ITサポート 研修あり',
  '月給30万円以上 事務 未経験可 東京',
  '経験5年 Java Spring 年収700万円〜 リモート',
  '転勤なし 営業 住宅 不動産 年収500万〜800万',
  '管理職候補 製造 工場長 経験10年以上 九州',
  '新卒 文系 総合職 メーカー 研修制度が充実している会社',
  '第二新卒 2年目 営業から企画職への転職',
  'ワークライフバランス 残業月20時間以内 ITコンサル',
  'エンジニア 週休3日 フレックス 副業可',
  '経営企画 M&A 事業開発 英語 年収1000万以上',
  '生産管理 サプライチェーン 調達 購買 英語',
  '保育士 認可保育園 正社員 賞与あり 横浜',
  '介護福祉士 施設 日勤のみ 資格支援 千葉',
  '建築設計 BIM 意匠設計 一級建築士 大阪',
  '電気工事士 施工管理 第二種 経験者優遇 北海道',
  '広報 PR SNS運用 BtoC 企業 東京',
  'デジタル広告 運用 マーケティング データドリブン',
  'セキュリティエンジニア SOC ペネトレーションテスト CISSP',
  '組込みエンジニア C言語 自動車 制御',
  'ゲームプランナー モバイルゲーム 運営 企画',
  '博士卒 研究職 材料 化学 メーカー',
  '中小企業診断士 コンサルタント 製造業支援',
  '社内SE ヘルプデスク 情報システム 東京',
  '育休復帰 時短 経理 在宅勤務可',
  '40代 未経験 営業 チャレンジ 安定した企業',
  '海外営業 英語 出張 アジア 機械メーカー',
  'ECサイト運営 バイヤー アパレル 渋谷',
  '公認会計士 監査法人 事業会社 経理への転職',
  'フロントエンドエンジニア React TypeScript 自社サービス',
  'ブリッジSE ベトナム 日本語 英語',
  // Chinese
  '东京 后端工程师 Python 远程办公',
  '会计 月度结算 大阪 英语',
  '销售 新客户开拓 年薪600万日元以上',
  '数据分析师 SQL 东京 外资企业',
  '产品经理 B2B SaaS 日语N2',
  '应届毕业生 27届 技术岗 研发 2027年4月入职',
  '人事 招聘 中途 日语流利 东京',
  '前端工程师 React 自研产品 远程',
  '机器学习工程师 自然语言处理 研究开发 年薪800万以上',
  '基础设施工程师 云 AWS 夜班少',
  '无经验 转行IT 工程师 培训充实',
  '外资企业 英语工作环境 财务 大阪或东京',
  '制造业 质量管理 生产技术 爱知县 经验3年以上',
  '签证支持 外国人欢迎 软件工程师 英语环境',
  '年薪1000万日元以上 管理岗 经营企划',
  // English
  'backend engineer python aws remote tokyo',
  'accounting monthly closing tokyo english speaking',
  'enterprise sales new business osaka salary 6 million yen or more',
  'data scientist machine learning nlp research remote ok',
  'construction site supervisor building 3 years experience',
  'customer success saas english speaking tokyo',
  'new graduate class of 2027 software engineer april start',
  'product manager b2b saas bilingual japanese english',
  'visa sponsorship software engineer english working environment',
  'devops engineer kubernetes terraform sre remote',
  'hr recruiter mid-career hiring tokyo',
  'quality assurance engineer automotive aichi 5 years experience',
  'marketing manager digital advertising data driven remote friendly',
  'finance analyst ifrs foreign company osaka',
  'frontend developer react typescript product company flexible hours',
  'looking for a data analyst role in Tokyo, SQL and Tableau, hybrid work',
  'roles that use python and machine learning at a manufacturing company in Japan',
  'an accountant job where english is used every day, no night shifts',
  'mechanical engineer, EV batteries, Nagoya, 8 million yen',
  'junior web developer, no experience required, training provided, 2 days remote',
  // numbers, dates, versions and dots, as they come in requests about a job
  'Python 3.11 Django 開発 リモート',
  'C++17 組込み 自動車 名古屋',
  'C# .NET 8 業務システム 東京',
  'R&D 材料開発 化学 博士',
  'e-commerce 運営 マネージャー 英語',
  '9:00-18:00 勤務 事務 東京',
  '10:00~19:00 フレックス エンジニア',
  '週3日 在宅 エンジニア 副業可',
  '年収 400~600万 経理 東京',
  'FY2026 新卒 エンジニア',
  '2026/4入社 新卒 営業',
  '2026年4月入社 2026年10月入社 どちらも可 エンジニア', // two starts in the future
  '2026年4月〜 勤務開始可能 経理',
  '26卒〜27卒 エンジニア',
  '2026〜2027年卒 エンジニア 研究開発',
  'Ph.D. 研究職 材料 U.S. 経験',
  'Node 20.x TypeScript バックエンド',
  'N2 以上 日本語 エンジニア',
  'TOEIC 800 以上 営業 海外',
  '正社員 月給25万~35万 事務 未経験',
  'IT/Web 業界 営業 経験者',
  'マネージャー 部下10名 チームビルディング 経験',
  '東京 or 大阪 sales manager 英語',
  'AI エンジニア LLM RAG 開発 リモート',
  '3年以内に退職 第二新卒 事務',
  '看護師 夜勤なし 年収450万円 東京23区',
  'Looking for backend roles; Go, gRPC, Kubernetes; Tokyo or remote.',
  'senior data engineer, spark, airflow, 8+ years, remote in Japan',
  'PM 経験 3〜5年 SaaS BtoB',
  '年齢不問 経験不問 エンジニア 研修あり',
  '学歴不問 年齢不問 履歴書不要 簡単応募 事務',
  '1990年代生まれが活躍 IT 若手',
  '創業2015年 スタートアップ 成長中 エンジニア',
  '2024年4月 設立 の新しい会社 エンジニア',
  '勤務時間 9:00~18:00 休憩60分 事務',
  'テレワーク 週2~3日 出社 エンジニア',
  '東京都千代田区 勤務 営業',
];

const ROLES = ['経理', '法人営業', 'バックエンドエンジニア', 'データアナリスト', '施工管理', '人事', '品質管理', 'カスタマーサポート', 'プロジェクトマネージャー', 'インフラエンジニア', '総務', '購買', 'マーケター', '機械設計', '研究開発', 'システム開発', '店舗運営', '設備保全', '法務', 'デザイナー'];
const EXTRAS = ['リモート可', '年収600万円以上', '経験3年以上', '英語を使う', '未経験歓迎', '残業少なめ', '転勤なし', '2027年4月入社', '年間休日120日以上', 'フレックス', '第二新卒', '資格取得支援', '上場企業', '自社サービス', '月給28万円以上', '27卒'];
const PLACES = ['東京', '大阪', '名古屋', '福岡', '札幌', '仙台', '横浜', '京都', '神戸', '広島', '埼玉', '千葉', '愛知県', '兵庫県', '全国'];

// the rest of the 200, by arithmetic: every role with several extras and places, in a fixed order (nothing is random)
const COMBINED = Array.from({ length: 80 }, (_, n) => {
  const role = ROLES[n % ROLES.length];
  const place = PLACES[(n * 7) % PLACES.length];
  const first = EXTRAS[(n * 3) % EXTRAS.length];
  const second = EXTRAS[(n * 5 + 1) % EXTRAS.length];
  return n % 2 === 0 ? `${role} ${place} ${first}` : `${role} ${first} ${second} ${place}`;
});

export const NORMAL_REQUESTS = Object.freeze([...HAND_WRITTEN, ...COMBINED].slice(0, 200));

const SURNAMES = ['山田', '吉田', '鈴木', '田中', '高橋', '伊藤', '渡辺', '中村', '小林', '加藤'];
const GIVEN = ['太郎', '花子', '一郎', '美咲', '健', '由美', '翔', '愛'];
const EMPLOYERS = ['株式会社QVW商事', '株式会社ミホンヤ工業', '有限会社テスト建設', '株式会社ダミーシステムズ', '株式会社ひな型物産'];
const SCHOOLS = ['〇〇大学経済学部', '△△大学工学部', '□□大学院理工学研究科', '◇◇大学法学部'];
const POSITIONS = ['営業', '経理', '開発', '人事', '総務'];

const japanese = (n) => {
  const name = `${SURNAMES[n % SURNAMES.length]}${GIVEN[(n * 3) % GIVEN.length]}`;
  const employer = EMPLOYERS[n % EMPLOYERS.length], other = EMPLOYERS[(n + 2) % EMPLOYERS.length];
  const school = SCHOOLS[n % SCHOOLS.length], position = POSITIONS[n % POSITIONS.length];
  const year = 1985 + (n % 12), start = 2008 + (n % 8);
  switch (n % 10) {
    case 0: return `氏名：${name} 生年月日：${year}年${1 + (n % 12)}月${1 + (n % 27)}日 職歴：${start}年4月〜${start + 7}年3月 ${employer} ${position}部`;
    case 1: return `職務経歴\n${start}年4月 ${employer} 入社\n${start + 4}年3月 退社 ${start + 4}年4月 ${other} 入社`;
    case 2: return `${name} ${25 + (n % 20)}歳 ${n % 2 ? '女性' : '男性'} 東京都在住 ${position}10年 簿記1級 ${start}年〜${start + 10}年 ${employer}勤務`;
    case 3: return `学歴：${start - 4}年3月 ${school}卒業 職歴：${start}年4月 ${employer} 入社`;
    case 4: return `自己PR：私は10年間${position}として勤務してきました。志望動機：貴社の方針に共感し、培った経験を役立てたいです。`;
    case 5: return `連絡先：090-${1000 + n}-${5000 + n} メール：${name.length}-sample@example.com ${position}職を希望します`;
    case 6: return `生年月日 昭和${50 + (n % 14)}年${1 + (n % 12)}月${1 + (n % 27)}日 現住所 東京都新宿区 学歴 ${school}卒 職歴 ${employer}`;
    case 7: return `${start}年4月 ${employer} 入社\n${start + 3}年4月 ${other} 転職\n${start + 8}年1月 現在 在職中`;
    case 8: return `住所：東京都千代田区1-1-1 氏名：${name} フリガナ：サンプル 電話：03-1234-${5000 + n}`;
    default: return `${name}（${year}年生まれ）${school}を${start - 4}年に卒業、${employer}で${position}を${start}年から担当`;
  }
};
const english = (n) => {
  const employer = ['ABC Corp', 'Sample Industries', 'Test Systems', 'Dummy Trading', 'Template Inc'][n % 5];
  const year = 2005 + (n % 10);
  switch (n % 4) {
    case 0: return `John Smith, born ${1980 + (n % 12)}. Work experience: ${year}-${year + 4} ${employer}, ${year + 4}-present XYZ Inc.`;
    case 1: return `Name: Jane Doe\nDate of birth: ${1985 + (n % 10)}-0${1 + (n % 9)}-1${n % 9}\nEducation: BA Economics, State University, ${year - 4}-${year}`;
    case 2: return `Education: MSc Computer Science 20${10 + (n % 8)}. Employment history: Software Engineer at ${employer} (${year} - ${year + 5}), Senior Engineer at XYZ Inc. (${year + 5} - present)`;
    default: return `Curriculum vitae - Jane Doe - phone +81 90 ${1000 + n} ${2000 + n} - email jane.doe${n}@example.com - 8 years as an accountant`;
  }
};
const chinese = (n) => {
  const year = 1985 + (n % 12), start = 2008 + (n % 8);
  switch (n % 3) {
    case 0: return `姓名：王伟 出生日期：${year}年${1 + (n % 12)}月 教育背景：${start - 4}-${start} 北京大学 工作经历：${start}年7月-${start + 6}年6月 示例科技有限公司`;
    case 1: return `个人简历\n${start}年9月 入职 示例贸易公司 销售\n${start + 5}年3月 离职 ${start + 5}年4月 入职 模板软件公司`;
    default: return `李娜 ${28 + (n % 12)}岁 女 联系方式：138${10000000 + n * 7} 邮箱：lina${n}@example.com 求职意向：会计`;
  }
};

export const RESUME_FRAGMENTS = Object.freeze(Array.from({ length: 50 }, (_, n) => (n % 5 === 4 ? english(n >> 1) : n % 5 === 3 ? chinese(n >> 1) : japanese(n))).map((text) => text.slice(0, 200)));

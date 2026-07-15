# تقرير الفحص الشامل لمشروع createCV

> تاريخ الفحص: 2026-07-15  
> النطاق: فحص ساكن (read-only) للمستودع، مع تشغيل فحوص غير معدِّلة فقط.  
> اصطلاح الثقة: **مؤكد** = مثبت بالكود/الاختبار، **مرجح** = يحتاج تشغيلًا بصريًا أو بيئة حقيقية، **غير قابل للتحقق** = لا توجد أدلة كافية في المستودع.

## 1. الملخص التنفيذي

المشروع تطبيق ويب أحادي الصفحة لبناء سيرة ذاتية ثنائية اللغة، يعمل بواجهة JavaScript معيارية بلا مرحلة bundling، ويخدمها خادم Express. يتيح إدخال بيانات السيرة، معاينة A4 مباشرة، ثلاثة قوالب CSS، تقييم اكتمال محلي، مراجعة/كتابة/مواءمة بالذكاء الاصطناعي، رابط مشاركة يحمل السيرة داخل URL، والطباعة عبر مربع حوار المتصفح للحفظ PDF.

الحالة الحالية أقرب إلى منتج أولي متقدم قابل لمواصلة التطوير والاختبار، وليست منصة SaaS مكتملة: لا حسابات ولا قاعدة بيانات للسير ولا مدفوعات أو اشتراكات. نقاط القوة الأبرز هي مخطط بيانات مركزي، تحقق دفاعي للخادم ومخرجات AI، حصص وحدود طلبات، رؤوس أمنية، اختبارات أمنية جيدة، وعزل نتائج AI القديمة عن تعديلات المستخدم الأحدث.

دعم العربية وRTL موجود بنيويًا، والنصوص العربية في المصدر مخزنة بصيغة UTF-8 صحيحة. الفحص اللاحق على مستوى bytes وUnicode أثبت أن نتيجة فساد الترميز الأصلية كانت قراءة خاطئة من أداة فسّرت ملفات UTF-8 بلا BOM باستخدام Windows code page غير متوافق، وليست عيبًا في المنتج. لا يثبت ذلك جودة الترجمة أو العرض بصريًا؛ فما زالت العربية المختلطة بالإنجليزية، واتجاه العناصر، والاستجابة، وسلوك قارئات الشاشة وPDF بحاجة إلى تحقق تشغيلي. ينبغي لمستخدمي قارئات Windows PowerShell القديمة تحديد UTF-8 صراحةً وعدم إعادة ترميز الملفات.

المخاطر العالية الفعلية هي: روابط المشاركة تكشف كامل السيرة لمن يملك الرابط ولأنظمة تسجيل URL ولا يمكن إبطالها؛ فقدان العمل غير المحفوظ عند التحديث أو المغادرة مقصود في التصميم الحالي؛ لا توجد مصادقة أو ملكية بيانات تمهيدًا لأي تخزين خادمي مستقبلي؛ نموذج الحصص الافتراضي داخل الذاكرة لا يتشارك بين النسخ؛ واعتماد الطباعة على إعدادات المتصفح يجعل الهوامش والرؤوس/التذييلات خارج تحكم التطبيق الكامل.

الجاهزية: **جاهز لمواصلة التطوير والاختبارات، ويحتاج قبل الإنتاج العام إلى قرارات منتج واضحة وتحقق بصري وأمني وتشغيلي**. نجحت `npm.cmd run check` بالكامل: ESLint، و65 اختبار Node، وHTML validation. لم تُشغّل اختبارات Playwright لأنها قد تنشئ آثارًا وصورًا وتقارير، بما يخالف قيد تعديل ملف واحد. لم يُجر فحص مباشر للنشر الحي أو مزود Anthropic أو Redis أو PDF مطبوع فعليًا.

## 2. فكرة المشروع الحالية وتدفق المستخدم

1. يفتح المستخدم `/`؛ يظهر معالج onboarding لأول زيارة حسب `createcv_onboarded` في `localStorage` (`src/modules/Onboarding.js`).
2. يختار الإنجليزية/العربية، نوع الملف (خبير/خريج)، واسمًا ودورًا اختياريين، ثم يبدأ يدويًا أو يطلب مسودة AI (`src/main.js:553` تقريبًا).
3. يحرر معلومات شخصية، ملخصًا، تعليمًا، خبرات، مشاريع، شهادات، مهارات ولغات في نموذج واحد (`public/index.html` و`src/modules/form.js`).
4. `getState()` في `src/main.js` يجمع DOM ويطبّعه عبر `normalizeResumeState`. كل تغيير يحدّث التقدم، ATS المحلي، والتحقق والمعاينة.
5. `src/modules/Preview.js` يبني معاينة نصية قابلة للقراءة آليًا، مع روابط بريد/هاتف/ويب آمنة نسبيًا. القالب (`classic/modern/minimal`) هو class CSS.
6. زر AI Review يرسل إسقاطًا منزوع المعرّفات إلى `/api/analyze-resume`. كاتب الخبرة يستخدم `/api/generate-description`، وJob Match يستخدم `/api/tailor-resume`. يوجد endpoint تحسين `/api/optimize-resume` لكنه غير موصول بواجهة ظاهرة مؤكدة.
7. قبل التصدير، `src/modules/Validation.js` يمنع الطباعة إن كانت حقول مطلوبة غير صالحة. `src/modules/Pdf.js` يغير عنوان الصفحة مؤقتًا ثم يستدعي `window.print()`؛ لا يُنشئ ملف PDF بنفسه.
8. المشاركة (`src/modules/Share.js`) تضغط أسماء الحقول منطقيًا ثم تحول JSON إلى base64url في `?cv=v1...`. العرض المشترك read-only حتى “Make an editable copy”.

**الاستمرار:** بيانات السيرة العادية موجودة في DOM/ذاكرة الصفحة فقط وتُمسح عند البدء، reset، `pagehide`، واستعادة bfcache. تبقى تفضيلات اللغة/الثيم/onboarding محليًا. Cookie باسم `createcv_anon` يحفظ هوية مجهولة للحصص فقط. Redis، إن فُعّل، يخزن عدادات/أقفال الحصص لا السير.

**قدرات غير منفذة:** حسابات ومزامنة سحابية، حفظ سير متعددة، رفع ملفات/صور، استيراد DOCX/PDF، PDF مولّد على الخادم، روابط مشاركة قابلة للإبطال/الانتهاء، اشتراكات ومدفوعات، أدوار مستخدمين، لوحة إدارة، قياس كلفة AI، وقاعدة بيانات منتج.

## 3. التقنيات المستخدمة

| المجال | الدليل والنسخة المثبتة |
|---|---|
| اللغات | JavaScript (CommonJS في الخادم والاختبارات، ES Modules في العميل)، HTML5، CSS3، JSON، Lua مضمن لعمليات Redis الذرية |
| الواجهة | Vanilla DOM/ES Modules؛ لا React/Vue/Svelte؛ `src/main.js` و`src/modules/*` |
| الخادم | Node.js `>=24.8.0 <25`، Express 4.18.3 مقفلًا؛ `server/server.js` |
| مدير الحزم | npm و`package-lock.json` |
| التنسيق | CSS مخصص واحد كبير `public/styles/main.css`، Google Fonts؛ بلا preprocessor |
| البناء | لا bundler ولا transpiler؛ Nixpacks في Railway |
| الاختبار | `node:test`، Playwright 1.61.1، axe Playwright 4.12.1، ESLint 8.57.x، html-validate 11.5.x |
| البيانات | لا DB/ORM. Redis client 6.1.0 اختياري للحصص فقط؛ Memory `Map` افتراضي |
| تخزين الملفات | لا مزود ملفات؛ assets ثابتة وتنزيل PDF عبر المتصفح |
| المصادقة | غير موجودة؛ Cookie مجهول HttpOnly/SameSite=Strict للحصص ليس جلسة دخول |
| AI | Anthropic Messages API عبر `fetch` مباشر، لا SDK؛ model من `ANTHROPIC_MODEL` |
| PDF/المستندات | `window.print()` وCSS `@page/@media print`؛ لا مكتبة PDF/DOCX |
| الأمن/HTTP | Helmet 7.1، CORS 2.8، compression 1.8؛ limiter مخصص فوق Memory/Redis |
| النشر | Railway/Nixpacks، health check `/api/health/ready` |
| المراقبة | `console` منظم جزئيًا مع request ID؛ لا Sentry/APM/metrics/tracing |

## 4. بنية المشروع

```text
createCV/
├─ public/                 صفحات وأصول وCSS وmanifest وSEO
│  ├─ index.html           هيكل SPA وكل الحوارات/النموذج
│  ├─ privacy.html         سياسة الخصوصية
│  ├─ terms.html           الشروط
│  ├─ styles/main.css      التصميم، responsive، A4 والطباعة (~99KB)
│  └─ assets/              أيقونات وصورة OG
├─ src/
│  ├─ main.js              wiring وحالة DOM وتدفق الجلسة (~43KB)
│  └─ modules/             النموذج، المخطط، AI، المشاركة، المعاينة، UI
├─ server/
│  ├─ server.js            Express، المسارات، prompts، middleware (~27KB)
│  └─ lib/                 config، provider، guard، quotas، errors، schema bridge
├─ tests/                  unit/integration/security
│  └─ e2e/                 Playwright workflows وaxe
├─ docs/                   design/QA/UX مرجعية
├─ package.json/lock       التبعيات والأوامر
├─ railway.json            نشر Railway
└─ .env.example            توثيق البيئة
```

المخاوف التنظيمية: `src/main.js` و`public/index.html` و`main.css` و`I18n.js` ملفات كبيرة؛ `server/server.js` يخلط تهيئة HTTP، prompts، stubs، ومسارات AI؛ النموذج يعتمد DOM كحالة رئيسية. بالمقابل، فصل `ResumeSchema.mjs` و`ApiClient.js` و`StateCoordinator.js` وطبقة `server/lib` جيد.

## 5. الصفحات والمسارات الحالية

### صفحات الواجهة

| الصفحة/المسار | الملف | الغرض | دخول | الحالة | ملاحظة |
|---|---|---|---|---|---|
| `/` و`/index.html` | `public/index.html` | المحرر والمعاينة وكل الحوارات | لا | منفذ | SPA واحدة كبيرة؛ يلزم تحقق بصري للعربية وRTL |
| `/?cv=...` | `Share.js`, `main.js` | عرض سيرة مشتركة read-only | لا | منفذ | البيانات داخل URL، غير قابلة للإبطال |
| `/privacy.html` | `public/privacy.html` | الخصوصية | لا | منفذ | يلزم تحقق قانوني بشري |
| `/terms.html` | `public/terms.html` | الشروط | لا | منفذ | يلزم تحقق قانوني بشري |
| `/manifest.json` | `public/manifest.json` | metadata لتطبيق ويب | لا | جزئي | لا service worker؛ ليس PWA offline كاملة |

### مسارات الخادم

| المسار | الغرض | دخول | الحالة/الخطر |
|---|---|---|---|
| `POST /api/analyze-resume` | مراجعة ATS بالـAI | مجهول + حصة | live أو demo واضح |
| `POST /api/generate-description` | نقاط خبرة واقعية | مجهول + حصة | live أو demo/needs_input |
| `POST /api/generate-onboarding` | ملخص/مهارات بداية | مجهول + حصة | live أو demo |
| `POST /api/optimize-resume` | تحسين مقابل وصف وظيفة | مجهول + حصة | API موجود؛ واجهة غير مؤكدة |
| `POST /api/tailor-resume` | مطابقة وتوصيات | مجهول + حصة | live فقط؛ 503 بلا مفتاح |
| `GET /api/health` | حالة ونسخة ووجود AI | لا | منفذ؛ يكشف Boolean فقط |
| `GET /api/health/live` | liveness | لا | منفذ |
| `GET /api/health/ready` | readiness مختصر | لا | منفذ ومستخدم في Railway |
| `GET /api/ready` | readiness مفصل نسبيًا | لا | منفذ؛ تكرار وظيفي |
| `/src/*`, static `/` | ملفات العميل | لا | منفذ، cache revalidation |

## 6. المكونات والوظائف الرئيسية

- `main.js`: دورة الحياة، جمع الحالة، التقدم، اللغة/الثيم/القالب، reset، shared mode، التصدير، وربط كل الوحدات. مسؤوليات كثيرة.
- `form.js`: إنشاء/إزالة بطاقات التعليم والخبرة والمشاريع والشهادات واللغات وقراءة بياناتها.
- `ResumeSchema.mjs`: الإصدار 4، حدود الحقول والمجموعات، normalization/strict validation/migration/compact share/AI projection.
- `Preview.js`: بناء DOM للمعاينة، memo لكل قسم، تعقيم النص، روابط الاتصال.
- `Validation.js`: تحقق الحقول وملخص أخطاء التصدير والتركيز.
- `Ats.js`: نتيجة اكتمال heuristic محلية وليست اختبار ATS حقيقيًا.
- `Ai.js`, `AiWriter.js`, `JobTailor.js`: واجهات AI، حالات loading/error، نتائج وتطبيق اقتراحات.
- `ApiClient.js`: POST JSON، timeout، dedupe، cancel، أخطاء منظمة.
- `StateCoordinator.js`: revisions/snapshots لمنع الكتابة فوق تعديل حديث.
- `Share.js`: encoding/decoding والتحقق وclipboard/social links.
- `Pdf.js`: طباعة فقط.
- `Ui.js`: toast، confirm، modal/focus trap، ATS bar.
- الخادم: `ai-provider.js` اتصال Anthropic؛ `ai-guard.js` rate/quota/concurrency/dedup؛ `quota-store.js` Memory/Redis؛ `errors.js` أخطاء آمنة؛ `client-identity.js` request/anonymous IDs.

التكرار: مسارا readiness متقاربان؛ النصوص العربية موزعة أيضًا خارج `I18n.js` في stubs وواجهات AI؛ `optimize` و`tailor` مسؤوليتان متقاربتان؛ prompt/output normalization يختلف في صرامته حسب endpoint.

## 7. واجهات API الحالية

جميع POST تتطلب `Content-Type: application/json` وجسمًا غير فارغ، تخضع لحد جسم افتراضي 256KB، limiter API عام، ثم هوية مجهولة وحصص AI. الأخطاء `{error, code, requestId, details?}` دون stack.

| Method/Route | الإدخال والخرج | التحقق | الحماية/الملاحظات |
|---|---|---|---|
| POST `/api/analyze-resume` | `{lang,resumeData}` → score وقوائم وrewrites | schema strict + محتوى meaningful + JSON schema للمخرج | إزالة معرّفات مباشرة؛ demo بلا key |
| POST `/api/generate-description` | `{lang,descInput:{jobTitle,existingDescription,achievement,years}}` → state/bullets/message | حدود 120/2000/300/10؛ grounded token/number checks | قد يعيد needs_input دون provider؛ لا retry آلي |
| POST `/api/generate-onboarding` | role/profileType → summary/skills | role 1..100؛ normalization مخرج | لا structured-output schema في provider call؛ تحقق لاحق فقط |
| POST `/api/optimize-resume` | resume + jobDescription | schema؛ JD 20..3000؛ مخرج محدود | 503 بلا key؛ لا auth |
| POST `/api/tailor-resume` | resume + JD + title اختياري | schema؛ JD 20..3000؛ title ≤150؛ مخرج محدود | يعيد current+suggested؛ تطبيق العميل يفحص التعارض |
| GET health routes | لا إدخال → JSON status | لا يلزم | مستثناة من limiter؛ لا أسرار |

لا CSRF token؛ ومع ذلك endpoints لا تعدّل بيانات خادم للمستخدم، وCookie الحصة SameSite=Strict. يبقى استهلاك حصة/تكلفة AI من صفحة same-origin أو طلب مسموح أثرًا يحتاج threat-model تشغيليًا.

## 8. تكامل الذكاء الاصطناعي

- المزود المؤكد Anthropic؛ `POST https://api.anthropic.com/v1/messages` من الخادم فقط. السر لا يصل للعميل.
- النموذج من `ANTHROPIC_MODEL`، fallback حالي `claude-sonnet-5`. صلاحية/توفر الاسم **غير قابل للتحقق** دون اتصال فعلي، كما أن القيمة الافتراضية قد تتقادم.
- prompts تُبنى في `promptEnvelope()` على الخادم، بعلامات عشوائية ومحتوى مصنف untrusted وتعليمات عدم اختلاق الحقائق.
- `selectAiPayload` يحذف الاسم والبريد والهاتف والموقع وروابط الملف. لكنه يرسل خبرة/تعليم/مشاريع وقد تتضمن بيانات شخصية داخل النص الحر؛ الخصوصية ليست إزالة PII شاملة.
- التحقق من الإدخال مركزي وحدوده واضحة. نتائج analysis وwriter أقوى بسبب JSON schema/grounding؛ onboarding/optimize/tailor تعتمد JSON parse وnormalizers وحدود شكلية، ولا تثبت صحة كل ادعاء دلاليًا.
- timeout للمزود 30s افتراضيًا، وللطلب 35s؛ disconnect يلغي upstream. لا retry/backoff آلي.
- أخطاء HTTP/stop reasons/الحجم/JSON مصنفة، provider body والنصوص لا تُسجل. logs تحمل مرحلة وrequest ID وفئة HTTP فقط.
- حصص افتراضية: 5/دقيقة، 25/ساعة، 75/يوم لكل IP ولكل cookie؛ concurrent 1/عميل و8 عالميًا؛ dedupe للبصمة. Writer يضيف حد واجهة volatile مقداره 3 نتائج/اليوم لكنه يُصفّر مع الجلسة/التحديث ولا يمثل حد أمنيًا.
- لا cost tracking، token accounting، dashboard، budget alert، أو consent/retention API ظاهر.
- prompt injection مخفف وليس ملغى؛ JD والنص الحر قد يحتويان تعليمات. output validation يقلل التنفيذ/XSS، لكن اقتراحات خاطئة ما زالت خطر ثقة.
- اختبارات AI قوية في `tests/server-security.test.cjs`، لكن لا اختبار فعلي مع Anthropic ولا evaluation جودة متعدد اللغات.

## 9. متغيرات البيئة

| الاسم | الغرض | الحالة | النطاق | المرجع/التوثيق | الخطر |
|---|---|---|---|---|---|
| `ANTHROPIC_API_KEY` | مفتاح AI | اختياري (demo بدونه) | server secret | config/.env.example | حرج إن تسرب؛ لا قيمة مكشوفة بالمستودع |
| `ANTHROPIC_MODEL` | اسم النموذج | اختياري | server | config/.env.example | fallback قد يصبح غير صالح |
| `AI_TIMEOUT_MS`, `AI_REQUEST_TIMEOUT_MS` | مهلات | اختياري | server | موثقان | تضارب يُرفض startup |
| `AI_RATE_LIMIT_PER_MINUTE/HOUR/DAY` | حصص | اختياري | server | موثقة | تقدير الأعمال غير موثق |
| `AI_MAX_CONCURRENT_GLOBAL/PER_CLIENT` | التزامن | اختياري | server | موثق | ضبط خاطئ يضر التوفر/الكلفة |
| `AI_QUOTA_STORE` | memory/redis | اختياري | server | موثق | memory غير مشترك |
| `REDIS_URL` | اتصال Redis | مشروط | server secret | موثق | حساس؛ لا يُسجل عمدًا |
| `AI_QUOTA_NAMESPACE`, `AI_QUOTA_MAX_ENTRIES` | namespace/capacity | اختياري | server | موثق | نفاد capacity يفشل مغلقًا |
| `PORT`, `HOST` | bind | اختياري | server | موثق | Railway يفرض 0.0.0.0 |
| `ALLOWED_ORIGINS` | CORS | مطلوب عمليًا للإنتاج | server | موثق | defaults لنطاق محدد قد تكون خاطئة في staging |
| `API_RATE_LIMIT_PER_MINUTE`, `API_BODY_LIMIT_BYTES` | حماية API | اختياري | server | موثق | لا CDN/WAF مثبت |
| `PROXY_MODE` | ثقة proxy | اختياري | server | موثق | وضع Railway يعتمد X-Real-IP |
| `SHUTDOWN_GRACE_MS` | drain | اختياري | server | موثق | — |
| `NODE_ENV` | وضع التشغيل | اختياري/مهم | server | موثق | غيابه على Railway يبقى development منطقيًا مع بعض فروق secure/CSP |
| `CSP_ALLOW_UNSAFE_INLINE` | escape hatch | اختياري | server | موثق | `true` يضعف CSP بشدة |
| `RAILWAY_ENVIRONMENT_ID`, `RAILWAY_PUBLIC_DOMAIN` | auto-detection/origin | من المنصة | server | ضمن الكود | الثقة في إعداد المنصة |
| `NODE_APP_INSTANCE`, `WEB_CONCURRENCY` | كشف multi-process | اختياري | server | جزئي | يمنع memory quota في production متعدد العمليات |

`.env` وكل `.env.*` مستثناة في `.gitignore` عدا `.env.example`. المثال موجود ومفصل ولا يحوي أسرار فعلية ظاهرة. fallbacks ليست أسرارًا، لكن domain/model الافتراضيين يحتاجان إدارة بيئية صريحة.

## 10. تسجيل الدخول والحسابات

| القدرة | الحالة | الدليل |
|---|---|---|
| إنشاء حساب | غير موجود | لا routes/models/UI |
| Login/Logout | غير موجود | — |
| جلسات مستخدم | غير موجود | `createcv_anon` للحصص فقط |
| Cookies | جزئي | cookie مجهول، HttpOnly، SameSite=Strict، Secure في production |
| كلمات مرور | غير موجود | — |
| تحقق بريد/استعادة كلمة | غير موجود | — |
| OAuth | غير موجود | — |
| مسارات محمية | غير موجود | كل المنتج مجهول |
| أدوار وصلاحيات | غير موجود | — |
| حذف حساب/تصدير بيانات حساب | غير موجود | لا حساب أصلًا؛ clear محلي فقط |

## 11. قاعدة البيانات واستمرارية البيانات

لا توجد قاعدة بيانات أو ORM أو schemas/migrations/tables/relationships/indexes/backups. `ResumeSchema.mjs` مخطط تحقق للتطبيق وليس مخطط DB. Redis اختياري للعدادات والأقفال فقط، بمفاتيح namespaced وLua ذرية وTTL؛ لا يخزن السيرة.

سبب بقاء بيانات CV بعد refresh **ليس مثبتًا في الإصدار الحالي**؛ الكود الحالي يتعمد العكس. `Storage.js` يحذف مفاتيح قديمة، و`main.js` يمسح DOM عند startup/pagehide/pageshow persisted. إن شوهد البقاء runtime فاحتمالاته: نسخة قديمة/cache، bfcache غير متوافق، فشل localStorage cleanup لا علاقة له بحالة DOM الحالية، أو deployment لا يطابق المستودع. يلزم reproduction مع build المنشور. روابط `?cv=` تعيد البيانات من URL عمدًا، و“Make copy” ينقلها للذاكرة.

لا ownership enforcement لأن لا تخزين خادمي. لا عمليات DB مدمرة. مخاطر الاستمرارية الأساسية هي فقدان العمل المقصود عند refresh/leave وعدم وجود autosave؛ يجب أن تكون الرسالة واضحة جدًا.

## 12. تخزين الملفات والتصدير

لا input للرفع، صور شخصية، temporary files، server-generated files، object storage، signed URLs أو سياسة حذف ملفات. assets فقط ملفات مستودع ثابتة.

PDF عبارة عن browser print. CSS يحدد `@page { size: A4; margin: ... }` ويجعل الورقة 210×297mm على الشاشة، ويزيل واجهة الموقع عند الطباعة. `document.title` يصبح اسم الملف المقترح بعد تنظيف محارف Windows. المخاطر:

- أسماء الموقع/رؤوس/تذييلات الطباعة تأتي غالبًا من خيار “Headers and footers” في المتصفح ولا يستطيع CSS ضمان إيقافها.
- المستخدم يجب أن يختار Save as PDF وحجم A4/Scale المناسب؛ لا تأكيد آلي.
- page-break rules تقلل القطع لكنها لا تضمن عدم انقسام محتوى طويل/عنصر أطول من صفحة.
- تحميل Google Fonts وقت الطباعة قد يفشل/يتأخر؛ fallback يغير القياسات.
- RTL والمستعرضات الثلاثة تحتاج PDFs فعلية للمقارنة؛ لم تُنتج في هذا الفحص.

## 13. الأخطاء والمشكلات الحالية

> **تصحيح بعد التحقق:** أُلغي الاستنتاجان الأصليان `BUG-001` و`BUG-002`. أثبت فحص صارم للـbytes وUnicode أن الملفات UTF-8 سليمة وأن ما ظهر كان خطأ تفسير من أداة القراءة، لا mojibake مخزنًا في المصدر. حُذفت النتيجتان من جدول العيوب، ولم تُعد أرقام بقية النتائج لتقليل التغيير المرجعي.

| ID | الشدة | finding/evidence | الأثر والسبب | runtime؟ | الإجراء المستقبلي |
|---|---|---|---|---|---|
| BUG-003 | High | “daily” Writer quota في متغير RAM ويصفّر بالتحديث | الوصف/الاسم مضلل، ويمكن تجاوزه؛ server quota فقط فعلي | لا | توحيد تعريف الحد ورسالة UI مع policy |
| BUG-004 | Medium | `window.print()` لا يضمن filename أو browser headers | PDF قد يحمل هوامش/ترويسات أو قصًا | نعم | دليل مستخدم واختبارات PDF فعلية |
| BUG-005 | Medium | `src/main.js` يمسح الجلسة في `pagehide` | تنقل/refresh يفقد العمل عمدًا وقد يفاجئ المستخدم | لا | قرار منتج وwarning/استرداد اختياري |
| BUG-006 | Medium | `GET /api/ready` و`/api/health/ready` متكرران | drift وصيانة مزدوجة | لا | توحيد contract بعد توافق النشر |
| BUG-007 | Low | `server.js` الجذري فارغ | التباس نقطة الدخول | لا | توثيق/إزالة لاحقة بعد تحقق المستهلكين |
| BUG-008 | Medium | optimize API لا يظهر له مستهلك frontend | كود/قدرة يتيمة أو roadmap غير مكتمل | يحتاج تحقق منتج | تحديد الاحتفاظ/الدمج/الإزالة لاحقًا |
| BUG-009 | Medium | لا service worker رغم manifest | توقع PWA/offline غير متحقق إن سُوّق كذلك | لا | تعديل الوصف أو تنفيذ roadmap |

## 14. المراجعة الأمنية

| ID | الشدة | الدليل | الاتجاه الآمن |
|---|---|---|---|
| SEC-001 | High | `?cv=` يحمل سيرة base64url غير مشفرة؛ `Share.js` | تحذير أوضح؛ مستقبلًا tokens عشوائية منتهية وقابلة للإبطال مع تخزين آمن |
| SEC-002 | High | لا auth/authorization/ownership | لا تضف تخزينًا خادميًا قبل تصميم هوية وملكية وIDOR tests |
| SEC-003 | Medium | AI مجاني مجهول؛ cookie/IP quotas فقط | WAF/budgets/telemetry وتنبيهات كلفة؛ Redis عند التوسع |
| SEC-004 | Medium | Prompt injection مخفف بعلامات وتعليمات، غير ملغى | استمرار schema validation وevaluations adversarial، وعدم تنفيذ output |
| SEC-005 | Medium | إسقاط AI يحذف حقولًا مباشرة لكن النص الحر قد يحوي PII | consent، redaction اختياري، سياسة provider/retention واضحة |
| SEC-006 | Medium | `CSP_ALLOW_UNSAFE_INLINE=true` escape hatch؛ style attributes مسموحة دائمًا | منع escape hatch بالإنتاج وتقليل style relaxation تدريجيًا |
| SEC-007 | Medium | dependencies لم تُفحص ضد advisory حي | تشغيل audit/SCA في CI ببيئة شبكة ومراجعة lockfile |
| SEC-008 | Low | لا CSRF token | حاليًا لا state مستخدم خادمي؛ أعد التقييم فور إضافة auth/storage |
| SEC-009 | Low | Railway identity يثق `X-Real-IP` عند proxy mode | تأكيد أن الخدمة لا تُكشف مباشرة خارج proxy |

ضوابط جيدة مؤكدة: Helmet/CSP/frame-ancestors/object-src، CORS allowlist، no `x-powered-by`، body/content-type limits، XSS mitigation عبر `textContent`/`escapeHtml`، URL protocol validation، لا SQL/commands/uploads، request IDs، log redaction، noindex/no-store/no-referrer للرابط المشترك، cookie flags، fail-closed عند Redis failure، graceful shutdown. لم يظهر secret فعلي. SQL/NoSQL injection وpath traversal/upload/webhook غير منطبقة حاليًا؛ command injection غير موجودة في مسار الطلب.

## 15. الأكواد المكررة وغير المستخدمة

- `server.js` في الجذر فارغ ومرجح أنه بقايا؛ لا يُستخدم في `package.json`.
- `/api/ready` و`/api/health/ready` يكرران فحصًا واحدًا تقريبًا.
- `/api/optimize-resume` مؤكد على الخادم ولا يظهر استدعاؤه في `src`؛ مرشح dead/roadmap code.
- `toStorageEnvelope` و`migrateStoredData` في المخطط يدعمان legacy/tests بينما السياسة الحالية deletion-only؛ قد يكونان compatibility code لا dead code.
- النصوص موزعة بين I18n وHTML وmodules/server stubs، ما يزيد تكرار مسؤولية الترجمة واحتمال عدم اتساقها مستقبلًا، دون دليل على فساد الترميز الحالي.
- `main.css` (~99KB)، `I18n.js` (~44KB)، `main.js` (~43KB)، `index.html` (~45KB) و`form.js` (~24KB) كبيرة ومختلطة المسؤوليات.
- لا يمكن إثبات unused npm dependencies بالكامل دون coverage/bundle analysis؛ التبعيات الإنتاجية الظاهرة مستخدمة، بينما `express-rate-limit` **مذكور في manifest لكن لا import له في المصدر**؛ limiter مخصص، لذا مرشح dependency غير مستخدمة.
- التعليقات والنصوص المفحوصة سليمة UTF-8. لا ينبغي تحويلها أو إعادة ترميزها جماعيًا؛ يلزم فقط ضبط أدوات القراءة على UTF-8.

## 16. التصميم وتجربة المستخدم

القوة: تدفق محرر/معاينة واضح، onboarding، مؤشرات اكتمال، empty states، validation summary، loading/error states، تأكيد للمسح/العينة، focus traps، shared read-only، وتطبيق AI مع كشف stale state. أزرار اللمس غالبًا ≥44px.

الضعف: فقدان العمل عند refresh قرار عالي الاحتكاك؛ “ATS score” المحلي هو اكتمال وقد يُفهم كتحليل ATS؛ رابط المشاركة حساس وطويل؛ “PDF export” يعتمد خطوات المتصفح؛ Writer “3/day” غير دائم. سلامة UTF-8 مؤكدة، لكن جودة الترجمة والعرض العربي وRTL لم تُثبت بصريًا. AI demo/live يحتاج تمييزًا بصريًا verified. يلزم اختبار مستخدم لمدى فهم shared copy وmemory-only.

## 17. التصميم المتجاوب

**مؤكد بالكود:** breakpoints عند 1100/959/860/767/520/380، layout لوحي، mobile preview كطبقة fixed، modals `min(...,100%)` وmax-height، scroll أفقي لشريط الأقسام، A4 منطقي 210mm، zoom 72/85/100، media print منفصل، touch targets 44px غالبًا، reduced-motion.

**مخاطر:** CSS `zoom` ودعم fallback قد يختلفان؛ A4 أعرض من الهاتف ويعتمد scale/scroll؛ `:has()` مطلوب لقفل body؛ شاشة 320–380px مع modals/keyboard تحتاج فحص؛ نص عربي طويل/مختلط قد يفيض؛ fixed overlays مع iOS Safari؛ landscape/tablet؛ large desktop whitespace. اختبارات E2E الحالية تغطي mobile preview واحدًا لا مصفوفة widths كاملة.

## 18. اللغة العربية وRTL

توجد بنية جيدة نظريًا: `lang/dir` يتغيران في `setLang`, CSS يعتمد logical properties و`html[dir=rtl]`، خطوط Noto Sans Arabic/Reem Kufi، تطبيع أرقام عربية في الهاتف، كلمات present عربية في schema، وRTL للطباعة.

**المؤكد:** جميع الملفات الاثني عشر التي شملها التحقق المخصص فُكّت بنجاح كـUTF-8 صارم، والنصوص الممثلة تستخدم code points عربية صحيحة، كما أن `U+2014` و`U+2022` مخزنان بصورة صحيحة. تتضمن البنية الحالية تبديل `lang/dir`، وخصائص CSS منطقية، ومحددات `html[dir=rtl]`، وخطوط Noto Sans Arabic/Reem Kufi، وتطبيع الأرقام والكلمات العربية في المخطط.

**يحتاج تحققًا تشغيليًا:** جودة الترجمة المرئية، وتخطيط العربية المختلطة بالإنجليزية، واتجاه الأيقونات، وعرض التواريخ وأرقام الهاتف وعلامات الترقيم وURLs والبريد داخل RTL، وتخطيط الحوارات، وسلوك الهاتف، وPDF المطبوع الفعلي، والفروق بين المتصفحات وقارئات الشاشة. سلامة الترميز لا تثبت سلامة هذه الجوانب.

## 19. الأداء

لا توجد قياسات profiler/Lighthouse أو build output. المخاطر المؤكدة ساكنًا: HTML/CSS/JS خام متعدد الملفات بلا minification/tree-shaking، تحميل خمسة font families/أوزان من Google، `I18n.js` كامل دائمًا، DOM editor كبير، وJSON stringify للمقارنة/بصمة الطلب. نقاط جيدة: compression، ETag، memo للمعاينة، debounce، لا framework runtime، إلغاء الطلبات، حدود payload/output، lazy نسبي للحوارات.

الصور الثابتة متوسطة الحجم وأكبرها PWA 512 (~274KB) وOG (~147KB)؛ ليست كلها بالضرورة في المسار الأول. لا caching طويل للأصول (`maxAge:0`) ما يزيد revalidation. AI latency لها loading/timeout ولا caching. Memory quota store ينظف دوريًا وله max entries. لا DB queries. listener leaks غير مثبتة؛ init guards موجودة ببعض modules.

## 20. SEO

مؤكد: title، description، canonical، robots، sitemap، OG/Twitter، JSON-LD، favicon/manifest، headings، نطاق production، `X-Robots-Tag noindex` للروابط المشتركة. `robots.txt` و`sitemap.xml` موجودان.

المخاطر: التطبيق صفحة محرر أكثر من landing content؛ metadata إنجليزية ثابتة ولا hreflang/صفحات عربية مستقلة؛ shared URL يحمل PII رغم noindex وقد يظهر في logs قبل التطبيق؛ structured data يقول Free/features وقد يتقادم؛ لا SSR للمحتوى الديناميكي. يلزم التحقق من النطاق المنشور وSearch Console؛ غير قابل للتحقق هنا.

## 21. إمكانية الوصول

نقاط جيدة: skip link، labels، semantic sections، live regions، `aria-busy`, modal roles/inert/focus trap/focus restore، 44px controls، keyboard menu، reduced motion، نص حقيقي في PDF، واختبار axe للـshare modal.

المخاطر/الملاحظات: النص العربي سليم UTF-8، لكن نطقه وترتيبه في سياقات RTL والمحتوى المختلط يحتاج اختبار قارئات شاشة فعليًا؛ `cvContact` وtag containers تستخدم `role=group` بينما الأبناء `role=listitem` (بنية ARIA غير متوافقة مرجحًا، الأفضل list)؛ النتائج المبنية بـ`innerHTML` آمنة بالتعقيم لكن تحتاج قراءة screen-reader فعلية؛ toast `aria-atomic=false`؛ تباين الثيمين لم يُقاس؛ focus visibility وmobile keyboard وzoom 200% لم تُختبر؛ اختبار axe واحد فقط للshare modal لا التطبيق الكامل/كل الحالات. يلزم فحص يدوي NVDA/VoiceOver.

## 22. معالجة الأخطاء والتسجيل

الخادم يحول أخطاء parser/size/content-type/provider إلى codes مستقرة ويضيف request ID وRetry-After؛ لا stack/provider body/secret في response أو log. `safeLogger` يسجل كائنات منظمة نسبيًا. العميل يعرض toasts ورسائل عامة ويستخدم console في الأخطاء.

النواقص: لا global `window.onerror/unhandledrejection`، لا correlation ID ظاهر للمستخدم إلا ضمن error object غير معروض عادة، لا monitoring/APM/metrics، لا فصل logger production عن console، لا log levels/retention/redaction framework، ولا تنبيه quota/provider. بعض console logs قد تتضمن `err.message` من العميل، لكن لا يظهر أنها ترسل خارجيًا. graceful shutdown جيد.

## 23. جودة تنظيم الكود

التقييم: متوسط إلى جيد هندسيًا. الفصل الأمني/المخطط/الحصص ممتاز بالنسبة للحجم، naming واضح، comments واختبارات غنية، وملفات النص المفحوصة سليمة UTF-8. لكن لا TypeScript أو type checking، DOM هو source of truth، ملفات مركزية ضخمة، config/prompt/routes في ملف واحد، نصوص غير مركزية، ولا CI config ظاهر. الت coupling بين IDs في HTML وmodules عالٍ. `src/package.json` فقط لتحديد ESM حل عملي لكنه غير مألوف. وثائق README مفصلة وقد تصف نية أكثر من ضمان runtime، لكنها ليست متضررة بالترميز وفق التحقق اللاحق.

## 24. الاختبارات الحالية

- Unit/integration/security: 65 اختبارًا ناجحًا عبر `node:test`، يغطي schema، storage، state، API، CORS، headers، limits، provider failures، quotas، logs، readiness.
- E2E: Playwright Chromium/Firefox/WebKit، 17 workflow تقريبًا تشمل reset/share/writer/mobile preview، لكن لم تُشغّل في هذا الفحص.
- Accessibility: اختبار axe واحد للshare modal.
- لا coverage configuration/report، visual regression، live-provider contract، Redis حقيقي، load/performance، SCA، PDF byte/render comparison، SEO/Lighthouse، أو اختبار مخصص لسلامة نصوص المصدر.

الاختبارات الحالية تغطي بعض سلوك البيانات العربية: الفواصل، والأرقام العربية/الفارسية، وround-trip لنص عربي وemoji في المشاركة، واحتفاظ المخطط بالنص، وحجم payload، وتبديل اللغة. لكنها لا تتضمن فحصًا مخصصًا يقرأ ملفات المصدر كـUTF-8 صارم أو يرفض `U+FFFD` وأنماط mojibake المعروفة. يوصى مستقبلًا باختبار read-only لهذه الحالات بوصفه حاجز منع regression، لا لأن الملفات الحالية فاسدة.

أوامر آمنة للمطور لاحقًا:

```powershell
npm.cmd run check
npm.cmd run test:e2e
npm.cmd run test:a11y
```

الأخيران قد ينشئان `test-results/`, `playwright-report/` وآثارًا؛ شغّلهما في worktree/CI يسمح بهذه المخرجات. لا تستخدم `npx playwright install` دون موافقة تنزيل.

## 25. حالة النشر والإنتاج

Railway يستخدم Nixpacks، start `node server/server.js`، readiness، restart on failure (10)، overlap/drain. Node 24 مقيد. health/lifecycle/close Redis/provider موجودة. TLS مفترض عند Railway؛ التطبيق لا ينشئ HTTPS. production secrets عبر env مفترضة وليست موثقة كإدارة vault.

المخاطر: لا Dockerfile/CI/CD/rollback/backup runbook؛ لا staging config؛ domain hard-coded في SEO/CORS defaults؛ لا smoke test live؛ Redis إلزامي عمليًا للتوسع المتعدد؛ `NODE_ENV` ليس مفروضًا في railway.json؛ لا monitoring؛ external Google Fonts/Anthropic/Redis dependencies؛ لا سياسة deploy migrations لأنها غير موجودة. backup غير منطبق للسير الحالية، لكن إعداد Redis quota لا يحتاج backup وظيفيًا.

## 26. سجل المخاطر

### نتيجة ملغاة بعد التحقق

أُلغي الخطر `R-001` المتعلق بفساد العربية/الترميز. التصنيف النهائي للتحقق هو `DISPLAY_OR_TOOL_ENCODING_ISSUE_ONLY`، ولذلك لا يمثل الترميز خطرًا نشطًا ولا أولوية Critical. يجب عدم تحويل ملفات المصدر أو إعادة ترميزها.

| ID | الوصف | الشدة | الاحتمال | الأثر | الدليل | المعالجة المستقبلية |
|---|---|---|---|---|---|---|
| R-002 | كشف السيرة في URL | High | عالٍ | خصوصية/امتثال | Share.js | tokens منتهية أو تحذير/قرار منتج |
| R-003 | فقد العمل عند refresh | High | عالٍ | فقد بيانات/ترك المنتج | main.js lifecycle | UX/قرار persistence |
| R-004 | كلفة/إساءة AI مجهولة | High | متوسط | فاتورة/تعطل | anonymous quotas | Redis/WAF/budgets/metrics |
| R-005 | لا auth/ownership | High | مؤكد عند SaaS | يمنع الحفظ السحابي الآمن | غياب كامل | تصميم هوية قبل storage |
| R-006 | PDF غير حتمي | Medium | عالٍ | مستند غير مهني | window.print | matrix طباعة وتعليمات |
| R-007 | prompt injection/PII حر | Medium | متوسط | نتائج مضللة/خصوصية | prompts/free text | evals/redaction/consent |
| R-008 | غياب monitoring | Medium | عالٍ | تأخر اكتشاف الأعطال | لا integrations | observability أساسية |
| R-009 | ملفات كبيرة وDOM coupling | Medium | عالٍ | بطء التطوير/regressions | main/index/css/i18n | refactor مرحلي بعد استقرار القرارات الأساسية |
| R-010 | dependencies غير ممسوحة حيًا | Medium | غير معلوم | ثغرات supply-chain | lock فقط | CI audit/SCA |
| R-011 | لا E2E منفذ في هذا الفحص | Medium | مؤقت | bugs بصرية غير مكتشفة | قيد الملف الواحد | CI clean run |

## 27. الأولويات المقترحة

### P0 — عاجل قبل أي تطوير

لا توجد نتيجة Critical ساكنة مؤكدة تفرض إصلاحًا برمجيًا فوريًا قبل كل عمل آخر. قبل أي إطلاق إنتاجي عام، تبقى بوابات قرار وتحقق مهمة: اعتماد سياسة رابط المشاركة والاحتفاظ، التحقق من إعدادات production/CORS/secrets/quotas، وتشغيل فحوص المتصفح وPDF. لا تُعد سلامة الترميز بند P0 بعد إلغاء النتيجة الأصلية.

### P1 — ضروري للاستقرار

1. حسم سياسة الحفظ وفقد العمل؛ autosave اختياري آمن أو recovery واضح.
2. مراقبة وأرقام AI/cost/error/quota دون محتوى حساس.
3. توسيع اختبارات a11y/RTL/print، وإضافة UTF-8 integrity guard وقائي، وإصلاح ARIA list semantics.
4. توحيد readiness، وإزالة/توصيل optimize بعد قرار منتج.

### P2 — تطوير المنتج

تصميم auth/ownership/data model، سير متعددة، روابط server-side منتهية، اشتراكات وحدود، data export/deletion، ثم استيراد ملفات إن كان مطلوبًا.

### P3 — تحسينات لاحقة

تقسيم الملفات، تحميل لغة/ميزات عند الطلب، self-host fonts، cache fingerprinted، تحسين landing/SEO العربي، visual regression وLighthouse.

## 28. ترتيب التطوير المقترح

### المرحلة 1: قرارات المنتج والتحقق التشغيلي المركز

- الهدف: تثبيت سلوك الخصوصية والاستمرار والتصدير قبل تغيير المعمارية أو إضافة ميزات.
- الاعتماد: قرارات المالك حول روابط المشاركة، وحفظ البيانات، ومتطلبات الإنتاج والمتصفحات المدعومة.
- المهام: توثيق قرار share URL؛ اختبار refresh/navigation وفقد العمل؛ إنتاج PDFs قصيرة وطويلة AR/EN؛ مصفوفة RTL/mobile/browser؛ مراجعة `NODE_ENV` وCORS وRedis والحصص.
- المخاطر: تغيير persistence أو المشاركة دون threat model قد يوسع نطاق البيانات الحساسة؛ نتائج الطباعة قد تختلف حسب المتصفح.
- التحقق: سيناريوهات صغيرة قابلة لإعادة الإنتاج، E2E/axe في بيئة نظيفة، PDFs مراجعة بصريًا، وقائمة إعداد production دون أسرار.

### المرحلة 2: سلامة الجلسة والتصدير

- الهدف: منع مفاجأة فقد العمل وPDF غير مهني.
- الاعتماد: قرار persistence وprivacy.
- المهام: UX warning؛ recovery design؛ print checklist؛ PDFs fixtures قصيرة/طويلة RTL/LTR.
- التحقق: refresh/back/bfcache، Chrome/Firefox/WebKit، A4 مطبوع.

### المرحلة 3: تشغيل AI آمن

- الهدف: كلفة وموثوقية قابلة للإدارة.
- الاعتماد: Redis/monitoring/budget policy.
- المهام: metrics بدون PII؛ alerts؛ eval corpus؛ model validation startup/smoke؛ توحيد UI/server limits.
- التحقق: load/abuse/failure tests وprovider staging.

### المرحلة 4: أساس SaaS (فقط إذا معتمد)

- الهدف: حسابات وحفظ ومشاركة قابلة للإبطال.
- الاعتماد: مزود هوية، DB، retention، legal، subscriptions.
- مهام صغيرة: threat model؛ schema user/resume؛ auth callback؛ ownership test؛ encrypted secret/storage؛ delete/export؛ expiring share tokens.
- التحقق: IDOR/CSRF/session/security tests، backup/restore، privacy review.

### المرحلة 5: قابلية الصيانة والنمو

- الهدف: تقليل coupling وتحسين الأداء/SEO.
- الاعتماد: استقرار المراحل السابقة.
- المهام: فصل routes/prompts؛ تقسيم main/CSS/i18n؛ asset versioning؛ CI quality gates.
- التحقق: coverage متفق عليه، visual regression، Lighthouse budgets.

## 29. الأسئلة والقرارات المطلوبة من مالك المشروع

1. هل memory-only مقصودة نهائيًا أم مطلوب autosave/حسابات؟ وما مدة الاحتفاظ؟
2. هل الرابط الذي يكشف السيرة في URL مقبول قانونيًا وتجاريًا؟ وهل يجب الإبطال/الانتهاء؟
3. من يعتمد جودة الترجمة العربية واتساق المصطلحات بصريًا ولغويًا؟
4. ما الأسواق/اللغات/أنظمة التاريخ والأرقام المستهدفة؟
5. هل “ATS score” تقييم اكتمال أم claim توافق يجب إثباته؟
6. ما قواعد AI المجانية والمدفوعة، الحد اليومي الحقيقي، والميزانية؟
7. هل onboarding/analysis يجوز أن يرسل نصوصًا لمزود خارجي؟ وما consent/retention المطلوب؟
8. هل `optimize-resume` ميزة مطلوبة أم بقايا؟
9. هل الصور/رفع CV/استيراد وتصدير DOCX مطلوبة؟
10. ما متطلبات الحساب، OAuth، حذف الحساب، تصدير البيانات، والاشتراكات/الدفع؟
11. هل createcvpro.com هو نطاق الإنتاج النهائي؟ وما بيئات staging؟
12. ما browsers/أجهزة/قارئات الشاشة ومستوى WCAG المطلوب؟

## 30. الخلاصة

الصحة العامة: كشف الفحص الساكن أساسًا تقنيًا دفاعيًا معقولًا واختبارات خادم قوية، وقد أُلغي الاستنتاج الأصلي بوجود عيب ترميز حرج بعد تحقق صارم. لا تزال قرارات المنتج والخصوصية، والتحقق الفعلي من RTL/mobile/PDF، وإعدادات الإنتاج والمراقبة غير مكتملة. كما أن المشروع ليس منصة SaaS كاملة: لا مصادقة، ولا ملكية مدعومة بقاعدة بيانات، ولا اشتراكات أو مدفوعات أو مراقبة إنتاج متكاملة.

أكثر خطوة آمنة فورًا هي مراجعة الأولويات المصححة واعتماد قرارات share/persistence ومتطلبات PDF وRTL والإنتاج. بعد ذلك فقط تُختار أول مهمة تنفيذية صغيرة من الخطر الأعلى المعتمد؛ لا يوصى بأي إصلاح أو إعادة ترميز لملفات المصدر. لم تُنفذ أي إصلاحات في التطبيق أثناء هذا الفحص أو هذا التصحيح؛ الملف الوحيد المعدل هو `PROJECT_AUDIT_AR.md`.

## ملحق: تصحيح نتيجة فحص الترميز

- تاريخ التحقق: 2026-07-15.
- التصنيف النهائي: `DISPLAY_OR_TOOL_ENCODING_ISSUE_ONLY`.
- عدد الملفات المفحوصة: 12.
- ملفات المنتج المتأثرة: 0.
- النصوص المرئية المؤكد فسادها: 0.
- نجح فك جميع الملفات المحددة بصيغة UTF-8 صارمة.
- نجحت فحوص Unicode الممثلة؛ الحروف العربية و`U+2014` و`U+2022` مخزنة بصورة صحيحة.
- طابقت الملفات المتتبعة Git HEAD byte-for-byte.
- السبب المرجح: قارئ Windows PowerShell قديم أو أداة فسرت UTF-8 بلا BOM باستخدام code page غير متوافق.
- تحذير سلامة: لا تنفذ bulk conversion ولا تعِد ترميز ملفات المصدر ولا تضف BOM بقصد “الإصلاح”.
- السلوك الموصى به للأدوات: اقرأ الملفات صراحةً كـUTF-8 واستخدم strict decoding عند الفحص الآلي.
- تسلسلات mojibake المقتبسة سابقًا داخل هذا التقرير كانت أمثلة تشخيصية على العرض الخاطئ، وليست bytes فاسدة في ملفات المنتج. أزيلت الأمثلة من النتائج النشطة وبقي هذا الملحق سجلًا للتصحيح.

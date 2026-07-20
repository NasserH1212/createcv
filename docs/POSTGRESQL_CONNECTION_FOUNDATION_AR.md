# دليل تشغيل أساس اتصال PostgreSQL في createCV

## 1. النطاق والحالة

يوفر هذا الأساس اتصال PostgreSQL خادميًا ومحايدًا تجاه المزود، خلف `SAAS_DATABASE_ENABLED`. الحالة المركزية للقدرة هي `connection_foundation`: أصبح الاتصال ودورة pool قابلين للتشغيل، لكن لا توجد migrations أو جداول أو حسابات أو جلسات أو سير محفوظة.

القيمة الافتراضية للعلم `false`. عند تعطيله لا يُطلب `DATABASE_URL`، ولا يُنشأ `pg.Pool`، ولا تحدث محاولة اتصال، وتبقى استجابات health وreadiness والسلوك المجهول كما كانت.

## 2. متغيرات الإعداد

| المتغير | الافتراضي | النطاق أو القيم |
|---|---:|---|
| `DATABASE_URL` | لا قيمة | مطلوب عند التفعيل؛ `postgres:` أو `postgresql:` فقط |
| `DATABASE_NETWORK_MODE` | `private` | `private` أو `public` |
| `DATABASE_SSL_MODE` | `disable` في development/test | `disable` أو `require`؛ مطلوب صراحة في production |
| `DATABASE_POOL_MAX` | 5 | 1–20 |
| `DATABASE_CONNECTION_TIMEOUT_MS` | 5000 | 1000–30000 |
| `DATABASE_IDLE_TIMEOUT_MS` | 30000 | 1000–300000 |
| `DATABASE_STATEMENT_TIMEOUT_MS` | 15000 | 1000–120000 |
| `DATABASE_STARTUP_MAX_ATTEMPTS` | 3 | 1–10 |
| `DATABASE_STARTUP_RETRY_MS` | 500 | 0–10000 |

تُحل الإعدادات مرة واحدة عند startup، وتكون immutable. لا تقرأ request handlers البيئة ولا يمكن لـheader أو query أو cookie أو body تغييرها.

## 3. سرية `DATABASE_URL`

`DATABASE_URL` سر خادمي قد يتضمن اسم مستخدم وكلمة مرور ومضيفًا ومنفذًا واسم قاعدة ومعاملات. يُضبط في secret store الخاص بمنصة النشر ولا يُحفظ في Git أو frontend أو logs أو health responses. تقبل عملية التحقق بيانات اعتماد URL-encoded المشروعة، ولا تعيد كتابة المتغير.

لا تطبع القيمة عند التشخيص، ولا تستخرج المضيف أو اسم المستخدم لأغراض logging.

## 4. الشبكة وTLS

- `private` هو الافتراضي ويفترض مسار شبكة خاصًا معتمدًا، لكنه لا يلغي التحقق من متطلبات TLS لدى المزود أو المؤسسة.
- `public` في production يتطلب `DATABASE_SSL_MODE=require`.
- production يتطلب تحديد SSL mode صراحة حتى مع الشبكة الخاصة.
- `require` يستخدم TLS مع `rejectUnauthorized: true`.
- لا يغير التطبيق `NODE_TLS_REJECT_UNAUTHORIZED` ولا يعطل التحقق عالميًا.

يجب اعتماد المنطقة والشبكات وشهادة TLS قبل التفعيل. لا يفترض هذا الدليل توفر خدمة أو منطقة لدى مزود معين.

## 5. خيارات pool

ينشئ lifecycle مثيل `pg.Pool` واحدًا عند التفعيل فقط، مع الحد الأقصى والمهلات المتحقق منها، واسم تطبيق آمن، وstatement timeout. لا تُسجل خيارات الاتصال، ولا تُنشأ pools إضافية تلقائيًا.

يجب ضبط `DATABASE_POOL_MAX` بالاشتراك مع عدد Railway replicas وحد الاتصال الكلي لدى قاعدة البيانات، لا لكل process بمعزل عن البقية.

## 6. ترتيب startup

1. تحليل الإعداد والتحقق منه.
2. التحقق من اعتماديات SaaS.
3. قفل القدرات الأخرى غير المنفذة.
4. إنشاء pool عند تفعيل database فقط.
5. تنفيذ probe وحيد للقراءة: `SELECT 1`.
6. تحرير client في كل الحالات.
7. بدء HTTP listen بعد نجاح probe.
8. إصدار diagnostics آمنة وسجل startup المعتاد.

لا توجد migrations أو schema inspection أو كتابة بيانات ضمن startup.

## 7. retries والأخطاء

تقتصر retries على أخطاء الاتصال المؤقتة المعروفة، وبعدد `DATABASE_STARTUP_MAX_ATTEMPTS`. لا يعاد خطأ الإعداد أو المصادقة بصورة عمياء. delay قابلة للإلغاء وينتهي المسار دون retry لا نهائي.

الأكواد التشغيلية الأساسية:

- `DATABASE_URL_REQUIRED`: العلم مفعّل دون URL.
- `DATABASE_URL_INVALID`: URL تالف أو protocol غير مدعوم.
- `DATABASE_NETWORK_MODE_INVALID`: network mode غير معروف.
- `DATABASE_SSL_MODE_REQUIRED`: SSL mode غير محدد في production.
- `DATABASE_SSL_MODE_INVALID`: SSL mode غير معروف.
- `DATABASE_PUBLIC_TLS_REQUIRED`: شبكة production عامة بلا TLS مطلوب.
- `DATABASE_CONNECTION_FAILED`: فشل دائم أو إيقاف startup.
- `DATABASE_STARTUP_TIMEOUT`: نفاد محاولات الاتصال المؤقتة.
- `DATABASE_CLOSED`: محاولة بدء lifecycle مغلقة.

تعرض السجلات code أو فئة آمنة ورقم المحاولة فقط، لا الخطأ الخام أو URL.

## 8. الحالات الداخلية

الحالات الآمنة هي `disabled` و`idle` و`connecting` و`ready` و`degraded` و`closing` و`closed` و`failed`. يحتوي snapshot على enabled والحالة وعدد المحاولات وفئة خطأ عامة فقط.

خطأ idle client في pool يُلتقط ويحوّل الحالة إلى `degraded` دون crash غير معالج أو إنشاء pool بديل.

## 9. readiness وliveness

- عند تعطيل database لا يتغير عقد readiness.
- عند التفعيل لا يبدأ HTTP إلا بعد وصول database إلى `ready`.
- إذا أصبحت `degraded` بعد startup تفشل readiness بالنمط العام الحالي دون تفاصيل داخلية.
- تبقى liveness مستقلة ما دام process نفسه يعمل.
- لا ينفذ public health request استعلام SQL جديدًا؛ يعتمد على الحالة الداخلية cached.
- يبقى `/api/health/ready` متوافقًا مع إعداد Railway الحالي.

## 10. diagnostics وredaction

يجوز لسجل startup عرض:

- `databaseEnabled`
- `databaseState`
- `databaseNetworkMode`
- `databaseSslMode`
- `databasePoolMax`

يُمنع عرض URL أو المضيف أو المنفذ أو المستخدم أو كلمة المرور أو اسم القاعدة أو الشهادة أو query أو raw error. لا تتغير استجابات health العامة لإظهار الإعداد.

## 11. shutdown

بعد إيقاف قبول اتصالات HTTP وفق المسار الحالي، يغلق التطبيق database lifecycle ثم quota store. الإغلاق awaitable وidempotent، وآمن قبل startup وبعد النجاح أو الفشل الجزئي. تُزال pool error listeners ويُستدعى `pool.end()` مرة واحدة. يغطي graceful shutdown إشارات `SIGTERM` و`SIGINT`، ويبقى force timeout الحالي حدًا أعلى للتعليق.

## 12. إجراء تفعيل مضبوط

1. اعتمد مزود PostgreSQL المُدار والمنطقة وإقامة البيانات.
2. تحقق من اتصال Railway والشبكة الخاصة أو سياسة الشبكة العامة.
3. اعتمد TLS والشهادات وحدود الاتصالات وpooling.
4. اعتمد backup وPITR واختبار الاستعادة وRPO/RTO.
5. ضع `DATABASE_URL` في secret store، لا في الملف أو Git.
6. اضبط قيم database الأخرى لكل بيئة.
7. اختبر staging وراقب عدم تسرب القيم.
8. فعّل `SAAS_DATABASE_ENABLED=true` في تغيير مضبوط.
9. أعد النشر وتحقق من startup وreadiness والسجلات.
10. نفذ smoke test لا يكتب بيانات.

لا يؤدي نجاح الاتصال إلى تفعيل الحسابات أو حفظ السير أو أي قدرة تابعة.

## 13. التراجع

1. أعد `SAAS_DATABASE_ENABLED=false`.
2. أعد النشر.
3. تحقق من startup وreadiness.
4. تحقق من استمرار الوضع المجهول وحصص AI.
5. تأكد من عدم بقاء اتصال جزئي.
6. حقق في code والفئة الآمنة دون طباعة الأسرار.

لا توجد في هذه المرحلة migrations أو بيانات منتج تحتاج تراجعًا أو استعادة.

## 14. الاختبار

الاختبارات الافتراضية تستخدم Fake Pool بالحقن ولا تتصل بقاعدة حقيقية. تغطي الإعداد والـprobe والـretry والفشل والحالة المتدهورة والإغلاق وإشارات process والمنافذ وredaction. لا يتطلب الاختبار الافتراضي `DATABASE_URL` حقيقيًا ولا يتصل بخدمة خارجية.

## 15. الحدود والخطوة اللاحقة

هذا الأساس لا يثبت migration tooling ولا ينشئ SQL أو جداول أو مستخدمين أو جلسات أو سيرًا. الدفعة التالية لا تبدأ إلا بعد اعتماد أداة migrations وخطة locking/checksums/backup/rollback، وتنفذ بصورة مستقلة عن connection foundation.

# دليل تشغيل migrations الخاصة بـPostgreSQL في createCV

## النطاق والحالة

يستخدم المشروع `node-pg-migrate` بالإصدار المثبت `9.0.0` كاعتماد تطوير فقط، بينما يبقى `pg` عميل PostgreSQL التشغيلي الوحيد. تعمل الأداة يدويًا وبصورة منفصلة عن startup الخادم و`npm start` و`npm.cmd run check` ومرحلة تثبيت الحزم. لم تُنفذ أي migration ولم يحدث اتصال بقاعدة بيانات ضمن إنشاء هذا الأساس.

## الأوامر المسموحة

على Windows تُستخدم الأوامر التالية:

- `npm.cmd run migrate:check`: فحص الإعداد غير السري والأسماء والمصادر والـchecksums بلا اتصال.
- `npm.cmd run migrate:create -- <safe-name>`: إنشاء ملف من القالب داخل `migrations/` بلا اتصال.
- `npm.cmd run migrate:manifest`: بناء manifest حتمي لـSHA-256 بعد اكتمال مراجعة الملف.
- `npm.cmd run migrate:dry-run`: معاينة عبر الأداة مع تعطيل إنشاء metadata schema وعدم تطبيق migration.
- `npm.cmd run migrate:up`: تطبيق migrations المعلقة يدويًا بعد استيفاء الحراسة.
- `npm.cmd run migrate:down -- --confirm-down-one`: تراجع migration واحدة فقط خارج production وبعد تفعيل الإذن.

لا توجد أوامر `redo` أو`fake` أو`mark-applied` أو bulk rollback، ولا تُقبل خيارات عشوائية أو تعطيل للقفل أو الترتيب أو المعاملة.

## إعدادات البيئة المنفصلة

| المتغير | الافتراضي | الغرض |
|---|---|---|
| `MIGRATIONS_ENABLED` | `false` | بوابة صريحة للأوامر المتصلة بقاعدة البيانات |
| `MIGRATIONS_DATABASE_URL` | بلا قيمة | عنوان PostgreSQL المخصص للأداة؛ لا fallback إلى `DATABASE_URL` |
| `MIGRATIONS_TARGET_ENV` | `development` | إحدى `development` أو`test` أو`staging` أو`production` |
| `MIGRATIONS_PRODUCTION_APPROVED` | `false` | بوابة الموافقة الأولى لـproduction |
| `MIGRATIONS_PRODUCTION_CONFIRM` | بلا قيمة | يجب أن يطابق token التأكيد الثابت حرفيًا عند production |
| `MIGRATIONS_ALLOW_DOWN` | `false` | يسمح بتراجع واحد فقط خارج production |

لا تُطبع قيمة URL أو مكوناتها، ولا تعاد كتابتها إلى `process.env`. إعداد migrations لا يستخدم إعداد اتصال التطبيق أو pool الخاص به.

## ضوابط production والتراجع

يتطلب `up` في production تفعيل migrations، وURL مخصصًا، و`MIGRATIONS_TARGET_ENV=production`، و`MIGRATIONS_PRODUCTION_APPROVED=true`، وتأكيدًا مطابقًا حرفيًا للقيمة المعتمدة في عقد الإعداد. لا تُسجل قيمة التأكيد. يبقى `down` محظورًا في production حتى مع اكتمال الموافقات.

خارج production يتطلب `down` كلًا من `MIGRATIONS_ALLOW_DOWN=true` و`--confirm-down-one`، ويقتصر على migration واحدة. لا يوجد تراجع شامل أو تعليم صامت بأن migration طُبقت.

## القفل والترتيب والمعاملات

- PostgreSQL advisory locking مفعّل دائمًا، ووضع التعارض `fail`.
- فحص ترتيب migrations مفعّل ولا يمكن تعطيله من CLI أو البيئة.
- التشغيل يستخدم معاملة واحدة افتراضيًا ولا يقبل خيار تعطيلها.
- metadata تحفظ مستقبلًا في `createcv_meta.schema_migrations`، منفصلة عن product schema.
- verbose SQL وfake mode معطلان.

## dry-run

يتطلب `dry-run` نفس الإعداد المخصص وسلامة manifest، لكنه يمرر `dryRun=true` ويمنع إنشاء metadata schema. لذلك لا يطبق migration ولا ينشئ schema. قد يحتاج اتصالًا يدويًا عند استخدامه تشغيليًا لقراءة حالة الأداة، لكنه لا يُستدعى في الاختبارات الافتراضية ولم يُستدعَ أثناء هذه الدفعة.

## دورة checksum والمراجعة

1. أنشئ migration بالأمر المضبوط.
2. أكمل محتواها ومراجعتها واختبار عقدها بلا قاعدة حقيقية.
3. شغّل `npm.cmd run migrate:manifest` بعد تثبيت المحتوى النهائي.
4. راجع `migrations/checksums.json` والتزم الملف والـmanifest معًا.
5. شغّل `npm.cmd run migrate:check` قبل الدمج والتشغيل.

الـmanifest حتمي ومرتب ويحتوي أسماء نسبية وSHA-256 فقط. اختلاف checksum ليس سببًا لتحديثه آليًا؛ يجب التحقيق في الملف أولًا. لا تعدّل migration طُبقت في بيئة مشتركة، بل أضف forward fix.

## النسخ الاحتياطي وخطة التراجع

قبل أي تشغيل production يجب إثبات نسخة حديثة قابلة للاستعادة، واختبار الاستعادة، ومراجعة RPO/RTO، ومدة الأقفال، وخطة rollback أو forward recovery. تفصل التغييرات المدمرة وغير القابلة للعكس وتحصل على موافقة تشغيلية صريحة. لا يُعد `down` بديلًا تلقائيًا للنسخ والاستعادة.

## تأكيد السلامة

حتى تاريخ هذا الدليل لا توجد migration منتج في المصدر، ولم تُنفذ migration، ولم يتم الاتصال بقاعدة محلية أو Railway أو staging أو production أو أي خدمة PostgreSQL بعيدة.

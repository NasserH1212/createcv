# أساس مخطط الهوية والجلسات في createCV

## 1. النطاق والحالة

تضيف migration المصدرية الأولى مخطط المنتج `createcv` وثلاثة جداول فقط: `users` و`auth_identities` و`user_sessions`. لا تتضمن سيرًا أو ملفات أو فوترة أو اشتراكات أو إشعارات أو إدارة، ولا تضيف بيانات seed. بقيت migration غير مطبقة؛ لا توجد قاعدة بيانات تحتوي هذا المخطط حتى الآن، ولا يوجد حساب مستخدم أو route للمصادقة أو الجلسة.

المصادقة المُدارة مؤجلة إلى أن يُختار مزود بعد مراجعة مستقلة. هذا الأساس محايد تجاه المزود ويجهز نموذج البيانات والأدوات التشفيرية فقط؛ لا SDK ولا callback ولا login أو registration أو logout ولا cookie مصادق عليه.

## 2. الهوية الخارجية والمستخدم المحلي

الهوية الخارجية هي subject ثابت يصدره مزود مصادقة مُدار مستقبلًا. أما `createcv.users` فهو principal محلي مستقل يمثل ملكية موارد createCV مستقبلًا. يربط `createcv.auth_identities` الاثنين دون اعتبار البريد مفتاح ملكية أو مصدر الحقيقة للمصادقة.

مسار الملكية المستقبلي يبدأ من `users.id`. كل هوية وجلسة تشير إلى المستخدم المحلي عبر `user_id`. موارد المستخدم المستقبلية يجب أن تُقيد بالمستخدم المصادق عليه ولا تثق بمعرف مالك يرسله العميل.

## 3. `createcv.users`

يحتوي الجدول جذر الملكية وحالة الحساب فقط:

- `id`: UUID أساسي غير مولد داخل PostgreSQL؛ التطبيق المستقبلي مسؤول عن توليده والتحقق منه.
- `status`: إحدى `active` أو`disabled` أو`deletion_pending` أو`deleted`، والافتراضي `active`.
- `created_at` و`updated_at`: `timestamptz` مع timestamp من قاعدة البيانات، و`updated_at >= created_at`.
- `disabled_at` و`deletion_requested_at` و`scheduled_deletion_at` و`deleted_at`: timestamps اختيارية لدورة الحساب.

يفرض النموذج أن الجدولة لا توجد بلا طلب حذف، وأن وقت الحذف المجدول لا يسبق الطلب، وأن `deletion_pending` يتطلب وقتي الطلب والجدولة، وأن `deleted` و`deleted_at` متلازمان. لا تنفذ migration workflow الحذف أو مهلة زمنية؛ بل تفرض الحالات المتسقة التي ستستخدمها service مستقبلية.

## 4. `createcv.auth_identities`

يمثل الجدول الربط بين مزود خارجي ومستخدم محلي:

- UUID أساسي بلا default.
- `user_id` إلزامي ويرجع إلى `createcv.users(id)`.
- `provider` فئة مزود محايدة و`provider_subject` معرفه الثابت؛ كلاهما غير فارغ بعد trimming.
- `email_normalized` نسخة metadata اختيارية و`email_verified` Boolean افتراضيه false.
- timestamps للإنشاء والتحديث مع ترتيب صحيح.

القيد الفريد على `(provider, provider_subject)` يمنع ربط الهوية الخارجية نفسها مرتين. البريد غير فريد عمدًا: قد تعطي جهتان البريد نفسه لشخصين مختلفين، ولا يجوز دمجهما تلقائيًا. البريد ليس مصدر حقيقة المصادقة.

لا يوجد `password_hash` لأن فئة المصادقة المعتمدة مُدارة مستقبلًا، ولا ينبغي لـcreateCV تخزين كلمات مرور المزود.

## 5. `createcv.user_sessions`

هذا جدول جلسات تطبيق opaque مستقبلية، وليس middleware جلسات منفذًا:

- UUID أساسي بلا default و`user_id` إلزامي.
- `token_hash` من نوع `bytea`، فريد، وطوله 32 بايت بالضبط.
- `created_at` و`last_seen_at`، مع منع أن يسبق آخر ظهور وقت الإنشاء.
- `idle_expires_at` و`absolute_expires_at`: كلاهما بعد الإنشاء، والانتهاء الخامل لا يتجاوز المطلق.
- `revoked_at` اختياري ولا يسبق الإنشاء.
- `revocation_reason` محدود إلى 100 حرف، ولا يجوز وجوده بلا `revoked_at`؛ يبقى السبب اختياريًا عند الإبطال.
- `rotated_from_session_id` مرجع اختياري إلى جلسة سابقة، مع منع self-reference.

التدوير يستخدم `ON DELETE SET NULL` حتى لا يمنع حذف جلسة أو مستخدم. المرجع يثبت lineage فقط ولا ينشئ token أو يطبّق rotation تلقائيًا.

## 6. token الخام والـhash

لا يخزن PostgreSQL token الجلسة الخام مطلقًا. الوحدة الخادمية تولد 32 بايت من randomness آمنة عبر `node:crypto` وتشفّرها base64url بلا padding. عند الحفظ المستقبلي يحسب التطبيق SHA-256 ويرسل Buffer بطول 32 بايت إلى `token_hash`. SHA-256 ينتج 256 bit، أي 32 بايت، ولهذا يفرض المخطط `octet_length(token_hash) = 32`.

المقارنة بين hashes ذات الطول الصحيح تستخدم `crypto.timingSafeEqual`. التحقق من صيغة token ليس مصادقة ولا يغني عن lookup للجلسة وفحص المستخدم والانتهاء والإبطال. لا تقارن tokens الخام مباشرة.

## 7. المفاتيح الخارجية والحذف

- `auth_identities.user_id → users.id` مع `ON DELETE CASCADE`.
- `user_sessions.user_id → users.id` مع `ON DELETE CASCADE`.
- `user_sessions.rotated_from_session_id → user_sessions.id` مع `ON DELETE SET NULL`.

حذف المستخدم ماديًا يحذف هوياته وجلساته التابعة. هذا لا ينفذ قرار الحذف أو مهلة الاسترداد؛ يجب على طبقة service مستقبلية احترام حالة الحساب والسياسة المعتمدة قبل الحذف النهائي.

## 8. الفهارس

- `auth_identities_user_id_idx`: استعلام هويات المستخدم.
- `user_sessions_user_id_idx`: استعلام جلسات المستخدم.
- `user_sessions_active_listing_idx` على `user_id, revoked_at, absolute_expires_at`: عرض الجلسات وحالتها.
- `user_sessions_expiration_cleanup_idx` على `absolute_expires_at, idle_expires_at`: تنظيف المنتهية.
- uniqueness على provider/subject وعلى token hash.

لا يوجد index منفصل لمرجع rotation لأن query pattern يبرره لاحقًا فقط؛ المفتاح الخارجي ذاته لا يفرض إنشاء index تلقائيًا.

## 9. البيانات المحظور تسجيلها أو تخزينها

لا تسجل tokens الخام أو hashes أو provider subjects أو UUIDs دون حاجة تشغيلية واضحة، ولا كلمات مرور أو access/refresh tokens أو بريد كامل أو CV أو prompts. لا يخزن هذا المخطط كلمات مرور أو IP كاملًا أو User-Agent خامًا أو بيانات سيرة أو فوترة أو ملفات أو أسعارًا أو أسرارًا.

البيانات المقصودة حاليًا metadata دنيا للهوية المحلية والربط والجلسة. ولا توجد بيانات فعلية؛ migration لا تنفذ inserts.

## 10. سلوك migration

الملف `20260720142934-create-identity-session-foundation.cjs` يستخدم CommonJS وواجهات `node-pg-migrate` فقط. مسار `up` ينشئ `createcv` ثم `users` ثم `auth_identities` ثم `user_sessions` مع القيود والفهارس المسماة. لا ينشئ UUID extension؛ التطبيق المستقبلي يولد UUIDs.

مسار `down` يحذف بالترتيب العكسي: `user_sessions` ثم `auth_identities` ثم `users`، وبعدها يحذف schema `createcv` دون broad cascade. لا يلمس `createcv_meta` أو جداول `public`. يظل `down` في production محظورًا من runner، وخارجها يقتصر على migration واحدة وموافقة CLI وenv صريحتين.

يحتوي `migrations/checksums.json` SHA-256 للملف. يجب نجاح `npm.cmd run migrate:check` قبل أي تشغيل، ولا يجوز تعديل migration بعد تطبيقها في بيئة مشتركة.

## 11. الحدود المؤكدة والخطوة التالية

- migration موجودة في source control فقط ولم تُنفذ.
- لا قاعدة بيانات تحتوي المخطط بعد.
- لا حساب مستخدم موجود.
- لا route مصادقة أو جلسة ولا cookie مصادق عليه.
- لا مزود تجاري مختار.
- لا repository يقرأ أو يكتب هذه الجداول بعد.

الحد التالي بعد المراجعة هو طبقة repository محايدة للمستخدم والجلسة باستعلامات parameterized وعملاء قاعدة مزيفين في الاختبارات. لا يبدأ adapter المصادقة المُدارة إلا بعد اختيار المزود، ولا تُنشأ واجهة حساب في هذه المرحلة.

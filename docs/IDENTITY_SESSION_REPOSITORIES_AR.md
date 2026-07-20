# أساس repositories الهوية والجلسات في createCV

## النطاق والنمط

توفر هذه المرحلة طبقة وصول خادمية محايدة للمزود فوق جداول `createcv.users` و`createcv.auth_identities` و`createcv.user_sessions`. لا تنفذ مصادقة أو HTTP routes أو cookies، ولا تنشئ حسابًا من الموقع. تستقبل كل repository عميلًا محقونًا يملك `query()`، سواء كان `pg` client أو pool-compatible adapter أو fake اختبار. لا تنشئ pool ولا تقرأ `process.env`.

تأتي أسماء schema والجداول حصريًا من `database-schema.js`. لا يقبل caller أسماء أعمدة أو ترتيبًا أو SQL fragments. كل قيمة runtime تمر عبر `$1`, `$2`… ولا تستخدم `SELECT *`. تحول الصفوف صراحة من snake_case إلى records JavaScript immutable، فلا تتسرب أعمدة مستقبلية عرضًا.

## الأخطاء والمعاملات

تستخدم الطبقة أكوادًا داخلية ثابتة لـclient/input/not-found/conflict/constraint/transaction، ولا تعكس SQL أو parameters أو رسائل PostgreSQL أو subjects أو hashes. يحول `23505` إلى conflict، وقيود FK/check/not-null إلى constraint violation.

ينفذ `withTransaction` التسلسل `BEGIN` ثم callback ثم `COMMIT`. عند الفشل ينفذ `ROLLBACK` ويحافظ على فئة الخطأ الأصلية الآمنة؛ nested transactions مرفوضة. لا توجد معاملات داخل العمليات أحادية الاستعلام.

## User repository

العمليات هي إنشاء مستخدم بـUUID يولده التطبيق، البحث بالمعرف، transition مشروط، طلب حذف، إلغاء الطلب، وإنهاء الحذف منطقيًا دون حذف مادي. الحالات المسموحة:

- `active → disabled | deletion_pending`
- `disabled → active | deletion_pending`
- `deletion_pending → active` للإلغاء
- `deletion_pending → deleted` عبر finalize المستحق فقط
- `deleted` نهائية

تتحقق جدولة الحذف قبل SQL، وتضبط request/schedule atomically. الإلغاء يمسحهما، والإنهاء يتطلب أن يحين `scheduled_deletion_at`. تستخدم updates الحالة المتوقعة في `WHERE`؛ zero rows تعني conflict بدل overwrite متزامن.

## Auth identity repository

ينشئ الربط، ويبحث حصريًا بالتطابق الدقيق لـprovider+subject، ويسرد هويات مستخدم محدد، ويحدث mirrored email metadata فقط. اسم provider يطبع trimming/lowercase بعقد ثابت؛ subject لا يغير لأن semantics يملكها المزود. uniqueness للـprovider/subject، أما البريد nullable وغير فريد ولا يستخدم للبحث أو الدمج أو إثبات الهوية. duplicate email مسموح. لا توجد `listAll` ولا unlink؛ فك آخر هوية مؤجل إلى service policy تستطيع تقييم قابلية الدخول.

## Session repository

يقبل hash فقط كـBuffer بطول 32 بايت؛ يرفض raw token والنصوص وhex/base64 وBuffers الخاطئة. إنشاء session يتحقق من ترتيب timestamps ولا يعيد hash. البحث النشط يتطلب عدم الإبطال، وعدم انتهاء idle أو absolute، وأن يكون المستخدم `active`; حالات `disabled` و`deletion_pending` و`deleted` لا تستمر بالمصادقة.

`touch` مشروط بالنشاط ويطبق minimum interval ويقيد idle expiry بـabsolute expiry. الإبطال يدعم جلسة واحدة scoped بـsession+user، أو hash داخلي للـlogout المستقبلي، أو كل جلسات مستخدم مع exclude ID parameterized. السياسة idempotent: الجلسة المبَطلة لا تُحدث ثانية وتعيد no row.

الدوران atomic: يقفل القديمة `FOR UPDATE`، يتحقق من نشاطها، يدرج الجديدة بـ`rotated_from_session_id`، ثم يبطل القديمة بسبب `rotated`، ويعمل rollback لأي فشل. لا يولد repository token. العرض النشط scoped ومرتب بـlast-seen ثم ID ولا يعيد hashes. cleanup primitive يدوي فقط، batch من 1 إلى 1000، يختار IDs بترتيب حتمي ثم يحذف المنتهية أو المبَطلة قبل cutoff؛ لا job تلقائي ولا global delete.

## Identity onboarding

workflow واحد يستقبل claims موثقة مستقبلًا وUUIDs مولدة تطبيقيًا. داخل transaction: يبحث provider/subject، ثم ينشئ user، ثم identity، ثم commit. وجود الهوية يمنع user جديدًا، وفشل الهوية يلغي user. لا بحث أو merge بالبريد، ولا session، ولا provider call أو اختيار مزود.

## أمن SQL والاختبارات

تثبت fake clients أن البيانات الهجومية والعربية ومحارف التحكم تبقى parameters ولا تغير شكل SQL. لا request objects أو env أو pools أو اتصالات خارجية، ولا enumeration أو delete عام. لا تسجل SQL parameters أو UUIDs أو البريد أو subject أو token/hash. الاختبارات لا تتصل بقاعدة حقيقية.

## الحالة والحد التالي

لم تُنفذ migration، ولم تُعدّل migration أو checksum، ولم يتم الاتصال بقاعدة بيانات. لا route مصادقة أو جلسة ولا cookie أو Account UI. الحد التالي، بعد موافقة مستقلة، هو عقد managed-auth adapter محايد، ثم session service وسياسة cookie؛ تبقى routes العامة وواجهة الحساب خارج هذه المرحلة.

# مقترح منطقي قابل للتوسع لبيانات createCV

> هذا المقترح غير تنفيذي: لا SQL ولا ORM ولا migrations ولا اختيار لمورد قاعدة بيانات أو دفع أو تخزين. كل التوصيات تحتاج موافقة مالك المنتج ومراجعة أمنية وقانونية.

## 1. مبادئ التصميم

- معرفات opaque غير متسلسلة لكل كيان يُكشف للعميل؛ الاستراتيجية الدقيقة تعتمد فئة قاعدة البيانات.
- مسار ملكية صريح يبدأ من `users.id` ولا يعتمد على إخفاء ID أو على UI.
- كل query لمورد مستخدم تقيد `owner_user_id` أو تصل إليه عبر FK موثوق داخل المعاملة.
- السيرة ثنائية اللغة وتُخزن UTF-8، مع `schema_version` مستقل عن DB migration version.
- أقل قدر ممكن من PII والسجلات، وعدم تخزين CV/prompts/job descriptions/provider outputs في accounting logs افتراضيًا.
- timestamps موحدة زمنيًا مع عرض المنطقة الزمنية في العميل.
- soft deletion فقط عندما توجد نافذة استرداد أو التزام تشغيلي؛ يليها حذف دائم مجدول.
- قيود uniqueness وFK وidempotency جزء من سلامة النظام وليست تحسينات اختيارية.
- النسخ الاحتياطي والاستعادة والتصدير والحذف متطلبات تصميم قبل أول migration إنتاجي.

## 2. اصطلاحات مشتركة

- المفاتيح الأساسية: `id` opaque، generated server-side.
- timestamps المعتادة: `created_at`, `updated_at`، و`deleted_at` عند تبرير soft delete.
- البريد يُخزن بصيغتي display/normalized عند الحاجة؛ normalized فريد وفق سياسة الحساب.
- الحالات enums منطقية مع transitions مقيدة في service layer وقيود DB حيث تدعم الفئة المختارة.
- الحقول السرية مثل token hash وpassword hash وprovider secret ciphertext لا تُسجل مطلقًا.
- التشفير الإضافي field-level يُقيّم للبريد، provider tokens، storage metadata شديدة الحساسية، وحقول الفوترة؛ لا يُفترض أنه بديل لضبط الوصول.

## 3. الكيانات المقترحة

### 3.1 `users`

- الغرض: principal داخلي ثابت وحالة الحساب والدور الأساسي.
- PK: `id` opaque.
- الحقول: `email_normalized` مطلوب، `email_display` مطلوب، `status` مطلوب، `role` مطلوب افتراضيًا user، `email_verified_at` اختياري، `session_version` مطلوب، locale اختياري، timestamps و`deleted_at` عند نافذة حذف معتمدة.
- العلاقات: 1:1 مع profile، و1:N مع identities/sessions/resumes/files/AI/subscriptions/notifications/activity.
- الملكية: السجل يمثل المالك نفسه؛ الوصول user حيث `id = auth.userId`.
- القيود: email normalized فريد بين الحسابات النشطة وفق سياسة إعادة الاستخدام بعد الحذف.
- الفهارس: email normalized، status، deleted/retention scan.
- الاحتفاظ والحذف: تعطيل فوري عند بدء الحذف، حذف دائم بعد المدة المعتمدة مع معالجة الالتزامات القانونية.
- الحساسية: البريد والحالة؛ لا يسجل البريد كاملًا في logs. قد يلزم field-level encryption حسب threat model.
- الاستعلامات: login lookup، profile، status/session-version، deletion jobs.

### 3.2 `user_profiles`

- الغرض: بيانات عرض غير credential مثل الاسم المفضل واللغة والمنطقة الزمنية.
- PK/FK: `user_id` هو PK وFK إلى users.
- الحقول: `display_name` اختياري، `locale` و`timezone` اختياريان، preferences JSON محدود، timestamps.
- الملكية: مباشرة عبر `user_id`.
- القيود/الفهارس: PK يكفي؛ تحقق allowlist للتفضيلات.
- الاحتفاظ: يحذف دائمًا مع المستخدم.
- الحساسية: الاسم والتفضيلات؛ لا تُسجل القيم. قد يكفي تشفير المزود عند السكون ما لم يقرر threat model خلافه.
- الاستعلامات: account settings وتهيئة الواجهة.

### 3.3 `auth_identities`

- الغرض: فصل المستخدم الداخلي عن password أو Google أو هوية managed provider.
- PK: `id` opaque؛ FK `user_id`.
- الحقول: `provider`, `provider_subject`, `password_hash` اختياري فقط للـself-hosted، `provider_email_snapshot` اختياري، `linked_at`, `last_used_at`, `disabled_at`.
- القيود: unique `(provider, provider_subject)`؛ identity password واحدة لكل user عند اعتمادها.
- الفهارس: user_id، provider/subject.
- الاحتفاظ: يحذف مع الحساب؛ metadata أمني محدود قد يبقى منفصلًا بعد anonymization وفق السياسة.
- الحساسية: password hash/provider subject؛ لا تُسجل. provider tokens لا توضع هنا إلا بتصميم تشفير مستقل ومبرر.
- التشفير: password hash ليس encryption؛ أي token مستمر يحتاج envelope encryption ومفاتيح مدارة.
- الاستعلامات: callback lookup، login، linking/unlinking.

### 3.4 `user_sessions`

- الغرض: جلسات متعددة الأجهزة والإبطال.
- PK: `id` opaque؛ FK `user_id`.
- الحقول: `session_token_hash` مطلوب، `session_version`, `created_at`, `last_seen_at`, `idle_expires_at`, `absolute_expires_at`, `revoked_at`, `revocation_reason`, `user_agent_family` اختياري، IP prefix/hash اختياري.
- القيود: token hash فريد؛ expiries منطقية.
- الفهارس: token hash، `(user_id, revoked_at, absolute_expires_at)`، expiry cleanup.
- الاحتفاظ: حذف token metadata بعد نافذة أمنية قصيرة من الانتهاء/الإبطال.
- الحساسية: token hash وdevice metadata؛ لا يسجل token أو IP كامل. قد يلزم تشفير metadata.
- الاستعلامات: authenticate، list devices، revoke one/all، cleanup.

### 3.5 `email_verification_tokens`

- الغرض: إثبات البريد الجديد أو الأولي.
- PK `id`، FK `user_id`.
- الحقول: `token_hash`, `email_normalized`, `purpose`, `expires_at`, `used_at`, `created_at`.
- القيود: token hash فريد؛ one active token policy حسب الغرض.
- الفهارس: token hash، user/purpose، expiry.
- الاحتفاظ: حذف سريع بعد الاستخدام/الانتهاء مع إبقاء event غير حساس إن لزم.
- الحساسية: token hash والبريد؛ لا يسجلان. encryption للبريد حسب السياسة.
- الاستعلامات: verify consume ذري، invalidate old، cleanup.

### 3.6 `password_reset_tokens`

- الغرض: reset ذات مرة واحدة.
- PK `id`، FK `user_id`.
- الحقول: `token_hash`, `expires_at`, `used_at`, `requested_context_hash` اختياري، timestamps.
- القيود: token hash فريد؛ إصدار جديد قد يبطل السابق.
- الفهارس: token hash، user/expiry.
- الاحتفاظ: حذف قصير بعد الاستخدام/الانتهاء.
- الحساسية: token hash وmetadata؛ لا تُسجل ولا تحتاج plaintext storage.
- الاستعلامات: consume transaction، revoke all، cleanup.

### 3.7 `resumes`

- الغرض: رأس السيرة المملوكة وحالتها الحالية وmetadata قابلة للفهرسة.
- PK `id`، FK `owner_user_id`.
- الحقول: `title` مطلوب، `locale`، `template_key`, `current_version_id` اختياري حتى أول حفظ، `revision` للتزامن، `status`, timestamps، `deleted_at` لنافذة استرداد إن اعتمدت.
- القيود: title length؛ current version يجب أن ينتمي للسيرة نفسها ويضبط بعد إنشاء النسخة.
- الفهارس: `(owner_user_id, deleted_at, updated_at)`, owner/title عند الحاجة، current_version.
- الاحتفاظ: soft delete مبرر فقط لسلة محذوفات محددة المدة، ثم حذف النسخ والملفات التابعة دائمًا.
- الحساسية: العنوان قد يحتوي PII؛ لا يسجل. تشفير إضافي محتمل حسب threat model.
- الاستعلامات: list user resumes، create، ownership lookup، optimistic update، deletion/export.

### 3.8 محتوى السيرة: بدائل `resume_sections`

- لا يُقترح جدول sections مستقل في النموذج المفضل مبدئيًا؛ يُحفظ document JSON داخل versions.
- إذا احتاج المنتج queries تحليلية على الخبرات/المهارات، يمكن إضافة read model أو أعمدة مشتقة بدل جعل كل حقل جدولًا منذ البداية.
- أي بديل normalized يحتاج PK لكل section، `resume_version_id`, `section_type`, ordering، وownership عبر version→resume→user، وحذفًا cascade مع النسخة.

### 3.9 `resume_versions`

- الغرض: immutable snapshots للسيرة ودعم history/conflicts/export.
- PK `id`؛ FK `resume_id`، و`created_by_user_id` اختياري/مطلوب للحساب النشط.
- الحقول: `version_number`, `schema_version`, `content_json`, `content_hash`, `source` (manual/autosave/import/copy), `base_version_id` اختياري، `created_at`.
- القيود: unique `(resume_id, version_number)` ويفضل content hash لمنع نسخة مطابقة غير ضرورية.
- الفهارس: resume/version desc، resume/created، base version.
- الملكية: version→resume.owner؛ لا query مباشرة بالـID دون join/owner scope.
- الاحتفاظ: policy لعدد/عمر النسخ؛ حذف دائم مع السيرة والحساب، إلا snapshot قانوني مبرر ومفصول.
- الحساسية: `content_json` شديد الحساسية ولا يسجل أو يدخل analytics. قد يحتاج field-level/envelope encryption إضافة إلى encryption at rest.
- الاستعلامات: load current، history، compare/restore، export، AI payload من نسخة محددة.

### 3.10 `templates`

- الغرض: سجل قوالب product-managed وإصداراتها المنطقية.
- PK `id` أو `template_key` ثابت داخلي.
- الحقول: key فريد، version، status، display names AR/EN، capabilities metadata، timestamps.
- الملكية: مورد نظام لا user-owned؛ admin policy للتعديل.
- الفهارس: key/status.
- الاحتفاظ: لا يحذف template مستخدم؛ يعطل مع إبقاء rendering compatibility.
- الحساسية: غير حساسة؛ لا يخزن HTML غير موثوق دون pipeline أمني.
- الاستعلامات: available templates، version compatibility.

### 3.11 `user_files`

- الغرض: metadata لملف مملوك دون binary داخل DB بالضرورة.
- PK `id`، FK `owner_user_id`، وربط اختياري بـresume/version.
- الحقول: `purpose`, `original_name` اختياري، `mime_type`, `size_bytes`, `storage_key`, `checksum`, `upload_status`, `scan_status`, `retention_until`, `deleted_at`, `permanently_deleted_at`, timestamps.
- القيود: storage key فريد، checksum/size/status، allowed purposes.
- الفهارس: owner/status، resume، retention/deleted scans، checksum عند dedup آمن.
- الملكية: owner مباشر مع تحقق الربط أن resume لنفس owner.
- الاحتفاظ: quarantine قصير، soft delete اختياري ثم حذف object دائم وتحديث tombstone.
- الحساسية: الاسم وstorage key؛ لا يسجل signed URL أو key كامل. قد يحتاج storage key encryption.
- الاستعلامات: list owner files، finalize upload، scan callback idempotent، signed download، retention deletion.

### 3.12 `ai_requests`

- الغرض: accounting وتشخيص غير محتوى لكل طلب AI.
- PK `id`، FK `user_id` اختياري للanonymous، و`resume_id/version_id` اختياريان، `retry_of_id` اختياري.
- الحقول: provider، model، feature، status، started/completed، latency_ms، input/output token counts اختياريان، estimated_cost_minor اختياري، currency/accounting unit، error_category، quota_effect، idempotency_key hash، anonymous_identity_hash قصير الاحتفاظ.
- القيود: idempotency unique ضمن owner/feature/window؛ status transitions.
- الفهارس: user/time، feature/status/time، subscription period، idempotency، retry.
- الملكية: user مباشر؛ anonymous لا يتحول تلقائيًا إلى ملكية حساب.
- الاحتفاظ: metadata حسب finance/abuse policy؛ anonymization أو حذف identifiers بعد الحاجة.
- الحساسية: لا full CV أو JD أو prompt أو provider output؛ لا API key. model/request IDs تعامل كmetadata محدودة.
- الاستعلامات: quota decision، usage dashboard، cost aggregation، incident/error metrics.

### 3.13 `ai_usage_daily`

- الغرض: تجميع يومي سريع حسب user/feature/model وربما subscription.
- PK مركب منطقي أو id؛ FK user/subscription اختياري.
- الحقول: usage_date، feature، provider/model، request/success/rejected counts، input/output tokens، estimated_cost_minor، quota_units.
- القيود: unique `(user_id, usage_date, feature, provider, model)`.
- الفهارس: user/date، plan/date للعمليات.
- الاحتفاظ: أطول من request rows إذا كانت aggregates بلا محتوى؛ تحذف/تُجهّل مع الحساب وفق السياسة والفوترة.
- الحساسية: سلوك استخدام؛ لا content. لا يسجل في application logs كاملًا.
- الاستعلامات: daily quota، billing period، dashboards.

### 3.14 `subscription_plans`

- الغرض: تعريف provider-neutral لإصدارات الخطط والحدود.
- PK `id`، key/version فريدان.
- الحقول: name AR/EN، status، currency مثل SAR، price_minor conceptually، billing_interval، entitlements JSON محدود، effective dates، VAT behavior metadata.
- الملكية: نظام/admin.
- الفهارس: key/version/status/effective.
- الاحتفاظ: immutable version بعد الاستخدام؛ تعطيل لا حذف.
- الحساسية: غير حساسة؛ الأسعار تحتاج دقة ومراجعة تجارية.
- الاستعلامات: catalog، entitlement snapshot، invoice interpretation.

### 3.15 `user_subscriptions`

- الغرض: ملكية اشتراك وحالته وفترته.
- PK `id`، FK `user_id`, `plan_id`.
- الحقول: status، provider_customer_ref/provider_subscription_ref مشفران أو محميان، period_start/end، trial_end، grace_end، cancel_at/end، canceled_at، entitlement_snapshot، timestamps.
- القيود: سياسة اشتراك فعال واحد أو دعم متعدد صريح؛ provider ref فريد عند وجوده.
- الفهارس: user/status، provider ref، period end/grace jobs.
- الاحتفاظ: سجلات مالية حسب المتطلب القانوني؛ فصل PII وتقليلها بعد حذف الحساب.
- الحساسية: provider refs وحالة الدفع؛ لا تسجل. encryption إضافي مرجح للrefs.
- الاستعلامات: entitlement، renewal state، cancel/upgrade/downgrade، webhook reconciliation.

### 3.16 `invoices`

- الغرض: سجل فاتورة provider-neutral وحقول VAT مفاهيمية.
- PK `id`، FK subscription/user/plan version.
- الحقول: provider_invoice_ref، status، currency (SAR متوقعة عند اعتماد السوق)، subtotal/tax/total minor units، VAT rate/amount، billing period، issued/due/paid timestamps، legal invoice reference، customer tax fields عند الحاجة القانونية.
- القيود: provider ref فريد، totals غير سالبة، currency/amount consistency.
- الفهارس: user/issued، subscription/period، provider ref، status/due.
- الاحتفاظ: وفق قانون الفوترة؛ لا cascade فوري إن منع القانون، بل فصل/anonymization مدروس.
- الحساسية: بيانات فوترة وضريبة؛ لا logs، تشفير إضافي محتمل.
- الاستعلامات: invoice list، reconciliation، export قانوني.

### 3.17 `payment_transactions`

- الغرض: محاولات charge/refund/failure provider-neutral دون بيانات بطاقة.
- PK `id`، FK invoice/subscription/user.
- الحقول: provider_transaction_ref، type، status، amount_minor، currency، failure_category الآمنة، idempotency_key، occurred_at، parent_transaction_id للrefund.
- القيود: provider ref/idempotency unique، refund لا يتجاوز الأصل عبر service/ledger rules.
- الفهارس: invoice، subscription/time، provider ref، status.
- الاحتفاظ: مالي حسب القانون.
- الحساسية: refs والفشل؛ لا PAN/CVV أو raw provider payload، لا logs.
- الاستعلامات: payment history، retry، refund، reconciliation.

### 3.18 `webhook_events`

- الغرض: استقبال idempotent وإعادة معالجة أحداث الدفع/الهوية لاحقًا.
- PK `id`، unique `(provider, provider_event_id)`.
- الحقول: type، received_at، verified_at، processed_at، status، attempts، next_retry_at، payload_digest، payload_ciphertext اختياري ومحدود الاحتفاظ، last_error_category.
- الملكية: نظام؛ الربط بالمستخدم يتم بعد التحقق والمطابقة.
- الفهارس: status/next retry، provider event، received.
- الاحتفاظ: raw payload أقصر ما يمكن؛ metadata أطول للتدقيق.
- الحساسية: signature/raw payload؛ لا logs. raw مشفر إن كان الاحتفاظ ضروريًا.
- الاستعلامات: dedup، worker queue، reconciliation، incident audit.

### 3.19 `notifications`

- الغرض: رسائل داخل المنتج وحالة التسليم، لا محتوى بريد كامل.
- PK `id`، FK `user_id`.
- الحقول: type، locale، safe template key، data JSON allowlisted، status، read/sent timestamps، expires_at.
- القيود: dedup key اختياري، schema لكل template.
- الفهارس: user/unread/created، expiry.
- الاحتفاظ: حذف بعد مدة معقولة؛ حذف مع الحساب.
- الحساسية: قد تكشف أحداث حساب؛ لا secrets أو reset tokens في data/logs، ولا CV content.
- الاستعلامات: unread list، mark read، delivery queue.

### 3.20 `user_activity_logs`

- الغرض: سجل أمني/منتج عالي المستوى للمستخدم مثل login أو export أو delete requested.
- PK `id`، FK user اختياري بعد anonymization.
- الحقول: event_type، occurred_at، request_id، session_id hash/مرجع اختياري، outcome، IP prefix/hash اختياري، metadata allowlisted.
- القيود: event taxonomy وmetadata schema؛ append-only منطقيًا.
- الفهارس: user/time، event/time، request ID.
- الاحتفاظ: محدد أمنيًا ثم anonymization/delete.
- الحساسية: لا resume text أو email كامل أو tokens أو provider output. encryption للmetadata إن احتوت معرفات.
- الاستعلامات: account security history، incident response، deletion/export evidence.

### 3.21 `admin_audit_logs`

- الغرض: تدقيق عمليات الإدارة والدعم عالية الأثر.
- PK `id`، FK `actor_user_id` وtarget user/resource اختياري.
- الحقول: action، reason_code، ticket_reference اختياري، occurred_at، request_id، outcome، before/after classification لا المحتوى.
- القيود: append-only وصلاحية كتابة محصورة؛ منع تعديل actor.
- الفهارس: actor/time، target/time، action/time.
- الاحتفاظ: أطول وفق سياسة أمنية/قانونية، مع حماية من العبث.
- الحساسية: لا نسخ CV أو prompts أو أسرار؛ لا يسجل سبب حر يحتوي PII دون ضوابط. تشفير/immutability مرجحان.
- الاستعلامات: مراجعة وصول admin، investigation، compliance reports.

## 4. مقارنة نماذج تخزين السيرة

| المعيار | Model A — sections مطبعة بالكامل | Model B — JSON versioned | Model C — هجين |
|---|---|---|---|
| سهولة التحرير | أعلى تعقيدًا لكثرة joins | ممتازة لعقد document | ممتازة مع metadata منفصلة |
| تطور schema | migrations كثيرة | schema version ومهاجر document | مرن مع migrations محدودة |
| الاستعلام داخل المحتوى | الأفضل | محدود/يعتمد DB JSON | metadata جيدة ومحتوى اختياري التحليل |
| version history | نسخ جداول/temporal معقد | snapshot طبيعي | snapshot طبيعي |
| export | إعادة تركيب | مباشر | مباشر |
| template rendering | يحتاج assembly | مطابق لحالة العميل | مطابق |
| validation | موزع بين DB/app | `ResumeSchema` + server | `ResumeSchema` + DB metadata |
| migration complexity | مرتفع | متوسط | متوسط ومنضبط |
| الحجم | أقل duplication لبعض الحقول | snapshots تكرر المحتوى | يقبل retention/dedup محسوب |
| AI payload | assembly ثم projection | projection مباشر | projection مباشر من version |

المقترح الخاضع لموافقة المالك هو **Model C**: `resumes` للملكية والعنوان والحالة و`resume_versions.content_json` كوثيقة immutable، مع أعمدة metadata وفهارس ضرورية فقط. يظل `ResumeSchema.mjs` عقد تحقق ومهاجرة document داخل التطبيق؛ لا يحل محل constraints أو migrations أو ownership في DB.

## 5. مسارات الملكية

| المورد | مسار الملكية الإلزامي |
|---|---|
| Resume | `resumes.owner_user_id → users.id` |
| Resume version | `resume_versions.resume_id → resumes.owner_user_id` |
| File | `user_files.owner_user_id → users.id`، وأي resume link يجب أن يطابق المالك |
| AI request | `ai_requests.user_id → users.id`؛ resume/version إن وجدا يجب أن يتبعا المستخدم نفسه |
| Subscription | `user_subscriptions.user_id → users.id` |
| Invoice | invoice→subscription→user مع user_id denormalized فقط بقيود consistency |
| Notification | `notifications.user_id → users.id` |

نمط query الآمن يبدأ دائمًا من `auth.userId`. مثال منطقي: جلب version عبر join إلى resume مع owner، لا جلب version بالـID ثم فحص اختياري لاحق. background jobs تحمل owner scope أو تعمل بسياسة system منفصلة قابلة للتدقيق.

## 6. نموذج محاسبة AI

- يسجل provider/model/feature/status/latency/error category وtokens عندما يقدمها المزود.
- estimated cost في minor accounting unit مع نسخة pricing metadata أو calculation version، دون الادعاء بأنها فاتورة نهائية.
- `quota_effect`: charged، not_charged، refunded، مع سبب آمن ومعاملة ذرية مع usage aggregate.
- `retry_of_id` يربط المحاولات، وidempotency hash يمنع الخصم المكرر.
- user/subscription billing period يحدد entitlement؛ anonymous identity تبقى منفصلة ولا تتحول تلقائيًا.
- لا يُخزن full CV أو job description أو prompt أو provider output في `ai_requests` أو `ai_usage_daily` افتراضيًا.

## 7. نموذج الاشتراك والدفع

- plans بإصدارات immutable؛ الاشتراك يحتفظ entitlement snapshot حتى لا تغير خطة قديمة بأثر رجعي.
- الحالات المقترحة مفاهيميًا: trialing، active، grace، past_due، canceled، ended، مع transitions provider-neutral.
- upgrade/downgrade يحدد effective timing وproration بعد قرار تجاري، لا داخل المخطط وحده.
- invoice وtransaction منفصلان: الفاتورة التزام، والمعاملة محاولة دفع/refund.
- webhook event unique وverified وidempotent قبل تغيير الاشتراك.
- SAR تمثل currency code، وكل مبلغ integer minor unit؛ VAT rate/amount وبيانات الفاتورة الضريبية تحدد قانونيًا قبل التنفيذ.
- لا تُخزن بيانات بطاقة أو raw secrets؛ مزود الدفع لم يُختر.

## 8. نموذج Metadata الملفات

- owner وpurpose وMIME والحجم وstorage key وchecksum وحالات upload/scan حقول إلزامية بحسب المرحلة.
- lifecycle: initiated → uploaded → quarantined/scanning → ready أو rejected → deleted → permanently_deleted.
- signed access ينشأ عند الطلب بعد ownership check، قصير العمر ولا يخزن كقيمة دائمة.
- soft delete فقط لنافذة recovery معتمدة؛ job حذف دائم يمسح object ثم يحدث tombstone idempotently.
- storage key لا يأتي موثوقًا من العميل ولا يكشف bucket داخليًا. لم يُختر مزود تخزين.

## 9. مخطط ER مفاهيمي

```mermaid
erDiagram
    USERS ||--|| USER_PROFILES : has
    USERS ||--o{ AUTH_IDENTITIES : authenticates_with
    USERS ||--o{ USER_SESSIONS : opens
    USERS ||--o{ EMAIL_VERIFICATION_TOKENS : receives
    USERS ||--o{ PASSWORD_RESET_TOKENS : receives
    USERS ||--o{ RESUMES : owns
    RESUMES ||--o{ RESUME_VERSIONS : versions
    RESUMES o|--o{ USER_FILES : attaches
    USERS ||--o{ USER_FILES : owns
    USERS ||--o{ AI_REQUESTS : makes
    RESUMES o|--o{ AI_REQUESTS : contextualizes
    USERS ||--o{ AI_USAGE_DAILY : aggregates
    USERS ||--o{ USER_SUBSCRIPTIONS : owns
    SUBSCRIPTION_PLANS ||--o{ USER_SUBSCRIPTIONS : defines
    USER_SUBSCRIPTIONS ||--o{ INVOICES : bills
    INVOICES ||--o{ PAYMENT_TRANSACTIONS : settles
    USER_SUBSCRIPTIONS ||--o{ PAYMENT_TRANSACTIONS : relates
    USERS ||--o{ NOTIFICATIONS : receives
    USERS ||--o{ USER_ACTIVITY_LOGS : generates
    USERS ||--o{ ADMIN_AUDIT_LOGS : acts
    WEBHOOK_EVENTS o|--o{ PAYMENT_TRANSACTIONS : produces
    TEMPLATES ||--o{ RESUMES : renders
```

المخطط يوضح العلاقات الأساسية فقط؛ token tables وlogs لا تمنح ownership بذاتها، والسياسات الفعلية يجب أن تطبق في DB/service معًا.

## 10. استراتيجية migrations والنسخ الاحتياطي

1. migration تُنشأ بعد اعتماد فئة DB والنموذج وADR، وتراجع ككود مستقل.
2. تمر development ثم staging ببيانات تركيبية، ثم production بعد backup ناجح واختبار restore حديث.
3. التغييرات forward-compatible: إضافة nullable/dual-read ثم backfill مراقب ثم constraint ثم إزالة لاحقة.
4. لا يعتمد rollback على down migration مدمرة؛ غالبًا rollback تطبيقي مع إبقاء الأعمدة الجديدة.
5. قبل destructive migration: snapshot/backup، تقدير lock، dry run، خطة توقف، وصلاحية restore.
6. restore testing دوري يقيس RPO/RTO المعتمدين، لا مجرد وجود backup.
7. retention jobs idempotent مع checkpoints وmetrics وdead-letter/alerts.
8. حذف الحساب workflow: lock account، revoke sessions، cancel/resolve subscription، delete resumes/versions/files، anonymize أو retain legal financial records، ثم finalize مع audit خالٍ من المحتوى.
9. export workflow: snapshot متسق لموارد المالك، ملف مشفر/خاص، signed download قصير، وحذف artifact تلقائي.
10. document migrations ترفع `schema_version` داخل JSON بتطبيع مختبر، مستقلة عن DB schema migrations.

## 11. قرارات مؤجلة صراحة

- فئة ومزود ومنطقة قاعدة البيانات، replication وRPO/RTO.
- استراتيجية PK الدقيقة.
- managed auth أو self-hosted وربط provider subjects.
- مدة session/token/log retention ونافذة حذف الحساب والسير.
- عدد resume versions وسياسة compaction.
- هل يلزم البحث/analytics داخل محتوى السيرة بما يغير النموذج الهجين.
- الحاجة إلى field-level encryption والجهة المديرة للمفاتيح ودورانها.
- مزود الدفع والأسعار وVAT والفاتورة القانونية وسياسة refunds/proration.
- مزود الملفات، الأنواع والأحجام والفحص والمنطقة والاحتفاظ.
- نموذج خطط AI والوحدات والتكلفة والحدود.
- admin policy وbreak-glass ومدة audit logs.

لا يجوز إنشاء migration أو اتصال DB قبل اعتماد هذه القرارات وتحديث threat model وعقود الحذف والتصدير.

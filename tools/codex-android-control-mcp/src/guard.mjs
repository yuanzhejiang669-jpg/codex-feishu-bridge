const SENSITIVE_PACKAGE_RULES = [
  {
    category: "payment_app",
    label: "支付/钱包应用",
    patterns: [
      /^com\.eg\.android\.AlipayGphone$/i,
      /^com\.unionpay(?:\.|$)/i,
      /^com\.mipay\.wallet$/i,
      /^com\.xiaomi\.payment$/i,
      /^com\.huawei\.wallet$/i,
      /^com\.google\.android\.apps\.walletnfcrel$/i,
      /^com\.paypal\.android\.p2pmobile$/i,
      /^com\.venmo$/i,
      /^com\.squareup\.cash$/i,
    ],
  },
  {
    category: "banking_or_finance_app",
    label: "银行/金融/券商应用",
    patterns: [
      /^com\.icbc(?:\.|$)/i,
      /^com\.chinamworld\.(?:main|bocmbci)$/i,
      /^com\.cmbchina\.(?:ccd|pb)(?:\.|$)/i,
      /^com\.bankcomm(?:\.|$)/i,
      /^com\.android\.bankabc$/i,
      /^com\.pingan\.(?:paces|pocketbank|lifeinsurance)(?:\.|$)/i,
      /^com\.ecitic\.(?:bank|creditcard)(?:\.|$)/i,
      /^com\.spdbccc(?:\.|$)/i,
      /^com\.cib\.(?:cibmb|xyk)(?:\.|$)/i,
      /^com\.cebbank(?:\.|$)/i,
      /^com\.psbc\.mbank$/i,
      /^com\.eastmoney\.android\.(?:berlin|fund)$/i,
      /^com\.hexin\.plat\.android$/i,
      /^com\.futu\.(?:trader|moomoo)(?:\.|$)/i,
      /^com\.binance\.dev$/i,
      /^com\.okinc\.okex(?:\.|$)/i,
      /^com\.coinbase\.android$/i,
      /^cn\.com\.cmbc\.newmbank$/i,
    ],
  },
  {
    category: "system_installer_or_security",
    label: "系统安装器/权限与安全中心",
    patterns: [
      /^com\.android\.packageinstaller$/i,
      /^com\.google\.android\.packageinstaller$/i,
      /^com\.miui\.packageinstaller$/i,
      /^com\.oplus\.appdetail$/i,
      /^com\.vivo\.appinstaller$/i,
      /^com\.android\.permissioncontroller$/i,
      /^com\.google\.android\.permissioncontroller$/i,
      /^com\.lbe\.security\.miui$/i,
    ],
  },
];

const SENSITIVE_ACTIVITY_PATTERNS = [
  {
    category: "payment_screen",
    label: "微信/应用内支付或转账页面",
    pattern: /(?:Wallet|PayUI|Remittance|LuckyMoney|CollectMain|OfflineCoinPurse|MallIndex|PayPwd|Cashier|Checkout|Payment|BiometricPrompt|ConfirmDeviceCredential)/i,
  },
  {
    category: "security_settings_screen",
    label: "系统锁屏/生物识别/重置设置页面",
    pattern: /(?:ChooseLock|ConfirmLock|Biometric|Fingerprint|FaceEnroll|MasterClear|FactoryReset|DeviceAdmin|AccessibilitySettings|ManageOverlay)/i,
  },
];

const PASSWORD_FIELD_PATTERN = /(?:password|passwd|passcode|pin_?code|pay_?pwd|sms_?code|verify_?code|otp|验证码|支付密码|登录密码|输入密码|交易密码|指纹验证|面容识别)/i;

const HIGH_RISK_ACTION_PATTERNS = [
  {
    category: "payment_confirmation",
    label: "支付/转账/下单确认动作",
    pattern: /(?:确认支付|立即支付|确认付款|立即付款|去支付|去付款|付款给|确认转账|立即转账|发红包|塞钱进红包|确认下单|提交订单|立即购买|开通免密|确认开通|授权扣款|pay\s*now|confirm\s*payment|send\s*money|transfer\s*now|place\s*order|buy\s*now)/i,
  },
  {
    category: "destructive_action",
    label: "删除/卸载/重置/注销等不可逆动作",
    pattern: /(?:确认删除|彻底删除|永久删除|清空全部|恢复出厂|格式化|注销账号|注销账户|卸载应用|确认卸载|全部清除|delete\s*account|factory\s*reset|erase\s*all|permanently\s*delete|confirm\s*uninstall|format\s*storage)/i,
  },
  {
    category: "permission_or_install",
    label: "高危系统授权或应用安装动作",
    pattern: /(?:允许安装|继续安装|始终允许|授予无障碍|开启无障碍|允许修改系统|设为设备管理员|allow\s*install|install\s*anyway|grant\s*accessibility|activate\s*device\s*admin)/i,
  },
];

export function normalizeGuardMode(value) {
  const raw = String(value || process.env.ANDROID_CONTROL_GUARD_MODE || "strict").trim().toLowerCase();
  if (raw === "balanced" || raw === "strict") return raw;
  return "strict";
}

export function isPasswordLikeNode(node = {}) {
  if (node.password === true || node.is_password === true || String(node.password).toLowerCase() === "true") {
    return true;
  }
  const combined = [node.resource_id, node.content_desc, node.hint, node.name]
    .filter(Boolean)
    .join(" ");
  if (!combined) return false;
  return PASSWORD_FIELD_PATTERN.test(combined);
}

export function inspectSensitiveContext({ packageName = "", activity = "", elements = [] } = {}) {
  const findings = [];
  const pkg = String(packageName || "").trim();
  const act = String(activity || "").trim();

  if (pkg) {
    for (const rule of SENSITIVE_PACKAGE_RULES) {
      if (rule.patterns.some((re) => re.test(pkg))) {
        findings.push({
          category: rule.category,
          label: rule.label,
          source: "package",
          match: pkg,
        });
      }
    }
  }

  if (act) {
    for (const rule of SENSITIVE_ACTIVITY_PATTERNS) {
      if (rule.pattern.test(act)) {
        findings.push({
          category: rule.category,
          label: rule.label,
          source: "activity",
          match: act,
        });
      }
    }
  }

  const passwordRefs = [];
  for (const el of Array.isArray(elements) ? elements : []) {
    if (el?.is_password) passwordRefs.push(el.ref || el.resource_id || "unknown");
  }
  if (passwordRefs.length > 0) {
    findings.push({
      category: "password_field_present",
      label: "当前界面包含密码或验证码输入框",
      source: "ui_tree",
      match: passwordRefs.slice(0, 5).join(", "),
    });
  }

  const primary = findings[0] || null;
  return {
    sensitive: findings.length > 0,
    category: primary?.category || null,
    label: primary?.label || "",
    findings,
  };
}

export function evaluateActionGuard({
  action = "",
  packageName = "",
  activity = "",
  targetElement = null,
  targetPackage = "",
  inputText = "",
  confirmSensitive = false,
  confirmReason = "",
  guardMode = normalizeGuardMode(),
} = {}) {
  const mode = normalizeGuardMode(guardMode);
  const effectivePackage = String(targetPackage || packageName || targetElement?.package || "").trim();
  const context = inspectSensitiveContext({
    packageName: effectivePackage,
    activity,
    elements: targetElement ? [targetElement] : [],
  });

  const triggers = [...context.findings];

  if (targetElement && isPasswordLikeNode(targetElement)) {
    const already = triggers.some((item) => item.category === "password_field_present");
    if (!already) {
      triggers.push({
        category: "password_field",
        label: "目标控件为密码/验证码输入区域",
        source: "element",
        match: targetElement.ref || targetElement.resource_id || targetElement.name || "password",
      });
    }
  }

  const labelText = [
    targetElement?.name,
    targetElement?.text,
    targetElement?.content_desc,
    targetElement?.resource_id,
  ].filter(Boolean).join(" ");

  if (labelText) {
    for (const rule of HIGH_RISK_ACTION_PATTERNS) {
      if (rule.pattern.test(labelText)) {
        triggers.push({
          category: rule.category,
          label: rule.label,
          source: "element_text",
          match: labelText.slice(0, 80),
        });
      }
    }
  }

  if (action === "open_app" && effectivePackage) {
    const pkgCheck = inspectSensitiveContext({ packageName: effectivePackage });
    for (const finding of pkgCheck.findings) {
      if (!triggers.some((t) => t.category === finding.category && t.match === finding.match)) {
        triggers.push(finding);
      }
    }
  }

  // Never allow automated typing of obvious payment PINs/passwords on password boxes without explicit user confirmation
  if ((action === "input" || action === "clear_and_input" || action === "type") && inputText && context.findings.some((f) => f.category === "password_field_present")) {
    if (!triggers.some((t) => t.category === "password_input")) {
      triggers.push({
        category: "password_input",
        label: "向密码或验证码输入框注入文本",
        source: "action",
        match: action,
      });
    }
  }

  if (triggers.length === 0) {
    return {
      allowed: true,
      blocked: false,
      mode,
      sensitive: false,
      triggers: [],
    };
  }

  const confirmed = confirmSensitive === true && String(confirmReason || "").trim().length >= 2;
  if (confirmed) {
    return {
      allowed: true,
      blocked: false,
      mode,
      sensitive: true,
      confirmedByUser: true,
      confirmReason: String(confirmReason).trim(),
      triggers,
    };
  }

  const primary = triggers[0];
  return {
    allowed: false,
    blocked: true,
    mode,
    sensitive: true,
    requires_user_confirmation: true,
    guard_category: primary.category,
    reason: `安全护栏已拦截高危操作（${primary.label}：${primary.match}）。为保护资金、隐私与系统安全，自动化工具默认禁止在此类页面直接执行 ${action || "操作"}。`,
    prompt_for_user: `检测到手机高危操作【${primary.label}】（${primary.match}），是否确认允许继续执行？如确认，请明确回复授权，或直接在手机上手动完成此步。`,
    triggers,
  };
}

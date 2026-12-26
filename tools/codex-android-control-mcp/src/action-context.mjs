import { evaluateActionGuard } from "./guard.mjs";
import { extractCompactElements } from "./ui-parser.mjs";

// A snapshot is a reference, not authority to use those coordinates on another page.
function sameTarget(a, b) {
  return ["package", "role", "full_resource_id", "name", "class_name", "is_password", "enabled"].every(k => a[k] === b[k])
    && a.bounds.every((v, i) => b.bounds[i] === v);
}

function unknown(message) {
  return { allowed: false, blocked: true, reason: message, needs_new_snapshot: true };
}

export function createActionCheck(adb, guardMode) {
  return async function check(serial, action, args, { snapshot, element, point, focus = false, expected } = {}) {
    const needsTree = Boolean(element || point || focus);
    let fg;
    let elements = [];
    try {
      if (needsTree) {
        const tree = await adb.dumpUiXml(serial);
        if (!/<hierarchy\b/.test(tree) || !/<\/hierarchy>/.test(tree)) return unknown("无法确认当前控件树。");
        elements = extractCompactElements(tree, { forGuard: true }).elements;
      }
      fg = await adb.getForegroundInfo(serial);
    } catch { return unknown("无法核实当前设备页面。"); }
    if (!fg?.package_name || (snapshot && (serial !== snapshot.device_id || fg.package_name !== snapshot.package_name ||
        (snapshot.activity && fg.activity !== snapshot.activity)))) {
      return unknown("设备或前台页面与快照不符。");
    }
    let targets = [];
    if (element) {
      targets = elements.filter(item => sameTarget(item, element));
      if (targets.length !== 1) return unknown("原控件已改变或无法唯一定位。");
    } else if (point) {
      const [x, y] = point;
      if (![x, y].every(Number.isFinite)) return unknown("坐标无效。");
      targets = elements.filter(({ bounds: [l,t,r,b] }) => x >= l && x < r && y >= t && y < b);
    } else if (focus) {
      targets = elements.filter(item => item.focused);
      if (action === "type" && (targets.length !== 1 || (expected && !sameTarget(targets[0], expected)))) {
        return unknown("未能确认输入焦点，请重新获取控件。");
      }
    }
    let confirmed = false;
    for (const target of targets.length ? targets : [null]) {
      const guard = evaluateActionGuard({
        action, packageName: fg.package_name, activity: fg.activity, targetElement: target,
        inputText: args.text || "", confirmSensitive: args.confirm_sensitive === true,
        confirmReason: args.confirm_reason || "", guardMode,
      });
      if (!guard.allowed) return guard;
      confirmed ||= guard.confirmedByUser === true;
    }
    return { allowed: true, confirmedByUser: confirmed };
  };
}

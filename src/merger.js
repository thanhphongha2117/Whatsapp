const DEFAULT_WINDOW_SEC = parseInt(process.env.MERGE_WINDOW_SEC || '3600', 10);

export function groupMessages(records, windowSec = DEFAULT_WINDOW_SEC) {
  if (!records || records.length === 0) return [];
  const sorted = [...records].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  const windowMs = (windowSec || 3600) * 1000;

  const groups = [];

  for (const r of sorted) {
    const isImage = !!r.media_path;

    if (isImage) {
      let newGroup = [r];
      const lastGroup = groups[groups.length - 1];
      if (lastGroup && lastGroup.every((x) => !x.media_path)) {
        const lastRec = lastGroup[lastGroup.length - 1];
        const sameSender = lastRec.chat_id === r.chat_id && lastRec.sender === r.sender;
        const withinWindow = (r.timestamp - lastRec.timestamp) <= windowMs;
        if (sameSender && withinWindow) {
          newGroup = [...lastGroup, r];
          groups.pop();
        }
      }
      groups.push(newGroup);
    } else {
      const lastGroup = groups[groups.length - 1];
      if (lastGroup) {
        const lastRec = lastGroup[lastGroup.length - 1];
        const sameSender = lastRec.chat_id === r.chat_id && lastRec.sender === r.sender;
        const withinWindow = (r.timestamp - lastRec.timestamp) <= windowMs;
        if (sameSender && withinWindow) {
          lastGroup.push(r);
          continue;
        }
      }
      groups.push([r]);
    }
  }

  return groups;
}

export function pickPrimary(group) {
  const firstImage = group.find((r) => r.media_path);
  if (firstImage) return firstImage;
  return group[0];
}

export function buildNotesFromGroup(group, primaryMsgId) {
  const others = group.filter((r) => r.msg_id !== primaryMsgId && r.body && r.body.trim());
  if (others.length === 0) return '';
  return others.map((r) => r.body.trim()).join(' | ');
}
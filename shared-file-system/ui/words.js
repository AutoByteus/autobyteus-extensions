// Every sentence of Shared File System's page, and how values go into them. The part answers codes and values; the
// page writes the sentence. The app's language arrives over the bridge (page.js).

const TEXT = {
  en: {
    thisMac: 'this Mac', thisComputer: 'this computer', ThisMac: 'This Mac', ThisComputer: 'This computer',
    off: 'Turn on Shared File System to share a folder or connect to one.',
    noAnswer: 'Shared File System doesn’t answer. Trying again…',
    note: 'Best on the same network: over the internet, git and many small files are slow. If two computers save the same file at once, the last save wins.',
    failed: 'It didn’t work. View log has the details.',
    cancel: 'Cancel', tryAgain: 'Try again', copy: 'Copy', copied: 'Copied',
    notCopied: 'Not copied. The text is selected: copy it yourself.',

    // why a folder or a name is refused
    folderMissing: 'Enter the folder to share.',
    notFull: 'Enter the full path, starting with /.',
    sharedLocation: '{root} is where shared folders appear. Choose another folder.',
    systemDisk: '/ is the whole system disk. Choose a folder of your own.',
    wholeDisk: '{path} is a whole disk. Choose a folder on it, for example {example}.',
    networkDrive: '{path} is on a network drive. Choose a folder on a disk of this computer.',
    noDisk: 'No disk is connected at {mount}. Connect it first, then share a folder on it.',
    system: '{path} is a system folder. Choose a folder of your own.',
    keys: '{path} holds keys or passwords. It can’t be shared.',
    containsKeys: '{path} contains your keys and passwords ({found}). Choose a folder inside it that doesn’t.',
    notWritable: 'AutoByteus can’t write to {path}. Choose a folder in your home folder or on a disk.',
    nameMissing: 'Enter a name.',
    nameInvalid: 'Use lowercase letters, digits, - and _ (up to 40).',
    nameInUse: '{computer} already shares a folder named {name}. Choose another name.',

    // why Share or Connect failed
    where: 'System Settings → Privacy & Security → Files & Folders → AutoByteus',
    macosOn: 'macOS on {computer}',
    notAllowed: '{macOS} doesn’t let AutoByteus use {disk}. Allow it in {where}.',
    nameUsedByOther: '{ThisMac} already uses a folder named {name}, from {computer}. Disconnect that one to free the name.',
    nameUsedByOwnShare: '{ThisMac} shares a folder named {name} itself. Stop sharing it to free the name.',

    // the one administrator step
    stepTitle: 'One step first on {thisMac}',
    stepIntro: 'Shared folders go in {root}, the same place on all your computers. Making it needs the administrator password, once.',
    macAsks: 'macOS asks for it in its own window; AutoByteus never sees it.',
    macAsksOn: 'macOS asks for it in its own window on {thisMac}; AutoByteus never sees it.',
    closed: 'The password window was closed. Nothing was changed.',
    waitingPassword: 'Waiting for the password in the macOS window…',
    runInTerminal: 'Run this in a terminal on {thisMac}; it asks for the password there:',
    continues: 'Continues by itself when it’s done.',

    // shared from other computers
    others: 'Shared from other computers',
    none: 'No other computer shares a folder yet.',
    noneHow: 'To use a folder from another computer, share it there: Settings → Extensions → Shared File System on that computer. If that computer isn’t paired with this one yet, pair them under Nodes first.',
    free: '{free} free',
    connect: 'Connect', connecting: 'Connecting…', connected: 'Connected', copyPath: 'Copy path',
    disconnect: 'Disconnect', disconnecting: 'Disconnecting…', disconnectQ: 'Disconnect {name}?',
    disconnectText: 'The files stay on {computer}. Agents working in it here get errors.',
    ended: 'No longer shared', endedLine: '{computer} · agents working in it get errors', dismiss: 'Dismiss',
    diskNotConnected: 'Disk not connected', notAllowedPill: 'Not allowed by macOS', notReachable: 'Not reachable',
    diskLost: 'Agents working in it get errors until {disk} is connected to {computer} again; it goes on by itself.',
    deniedHere: 'Agents working in it get errors until you allow it in {where}; it goes on by itself.',
    deniedHereOn: 'Agents working in it get errors until you allow it in {where} on {computer}; it goes on by itself.',
    deniedThere: 'Agents working in it get errors until macOS on {computer} lets AutoByteus use {disk}; it goes on by itself.',
    offThere: 'Agents working in it get errors until Shared File System is on again on {computer}; it reconnects by itself.',
    away: 'Agents working in it get errors until {computer} is back; it reconnects by itself.',
    itsDiskAway: 'its disk isn’t connected',
    notAllowedThereShort: 'macOS there doesn’t let AutoByteus use its disk',
    offShort: 'Shared File System is off there',
    unreachableShort: 'not reachable',
    theirDiskFull: '{computer}’s disk is nearly full: {free} left. When it is full, saving in {name} fails on every computer.',

    // shared from this computer
    mine: 'Shared from this computer', mineOf: 'Shared from {computer}',
    name: 'Name', folder: 'Folder', browse: 'Browse…', share: 'Share', sharing: 'Sharing…',
    newFolder: 'New folder: {thisMac} makes it when you share.',
    seeAt: 'Your other computers see it at {path}.',
    seeUnder: 'Your other computers see it under {root}.',
    freeSpace: 'Free space', freeOf: '{free} free of {size} on {disk}',
    unknownDisk: 'Unknown until the disk is back', unknownAllowed: 'Unknown until macOS allows it',
    path: 'Path on your computers', connectedComputers: 'Connected computers', noComputer: 'No computer yet',
    stop: 'Stop sharing', stopping: 'Stopping…', stopQ: 'Stop sharing {name}?',
    stopOne: '{computers} is disconnected. Agents working in it get errors. ',
    stopMany: '{computers} are disconnected. Agents working in it get errors. ',
    stopFiles: 'The files stay in {folder}.',
    keepMac: 'Keep {thisMac} awake with AutoByteus open: while it sleeps or AutoByteus is closed, your other computers can’t reach this folder.',
    keepLinux: 'Keep {thisMac} on with AutoByteus running: while it is off, your other computers can’t reach this folder.',
    mineDiskAwayMac: 'Connect {disk} to {thisMac} again. The shared folder is on it, so no computer can use it until then. Sharing goes on by itself.',
    mineDiskAwayLinux: 'Mount {disk} at {mount} again. The shared folder is on it, so no computer can use it until then. Sharing goes on by itself.',
    mineNotAllowed: ' The shared folder is on it, so no computer can use it until then. Sharing goes on by itself.',
    mineFolderGone: '{folder} isn’t there any more. Put it back, or stop sharing.',
    myDiskFull: '{disk} is nearly full: {free} left. When it is full, saving in {name} fails on every computer.',
  },
  'zh-CN': {
    thisMac: '这台 Mac ', thisComputer: '这台电脑', ThisMac: '这台 Mac ', ThisComputer: '这台电脑',
    off: '打开共享文件系统后，即可共享文件夹或连接到共享文件夹。',
    noAnswer: '共享文件系统没有响应。正在重试…',
    note: '最好在同一个网络中使用：通过互联网时，git 和大量小文件会很慢。如果两台电脑同时保存同一个文件，以最后保存的为准。',
    failed: '没有成功。“查看日志”中有详细信息。',
    cancel: '取消', tryAgain: '重试', copy: '复制', copied: '已复制',
    notCopied: '没有复制成功。文字已选中，请自行复制。',

    folderMissing: '请输入要共享的文件夹。',
    notFull: '请输入以 / 开头的完整路径。',
    sharedLocation: '{root} 是共享文件夹出现的位置。请选择其他文件夹。',
    systemDisk: '/ 是整个系统磁盘。请选择你自己的文件夹。',
    wholeDisk: '{path} 是整个磁盘。请选择其中的一个文件夹，例如 {example}。',
    networkDrive: '{path} 位于网络磁盘上。请选择这台电脑的磁盘上的文件夹。',
    noDisk: '{mount} 处没有连接磁盘。请先连接磁盘，再共享其中的文件夹。',
    system: '{path} 是系统文件夹。请选择你自己的文件夹。',
    keys: '{path} 存放着密钥或密码，不能共享。',
    containsKeys: '{path} 包含你的密钥和密码（{found}）。请选择其中不包含它们的文件夹。',
    notWritable: 'AutoByteus 无法写入 {path}。请选择你的主文件夹中或某个磁盘上的文件夹。',
    nameMissing: '请输入名称。',
    nameInvalid: '请使用小写字母、数字、- 和 _（最多 40 个）。',
    nameInUse: '{computer} 已经共享了一个名为 {name} 的文件夹。请换一个名称。',

    where: '“系统设置” → “隐私与安全性” → “文件和文件夹” → AutoByteus',
    macosOn: '{computer} 上的 macOS',
    notAllowed: '{macOS} 不允许 AutoByteus 使用 {disk}。请在{where} 中允许。',
    nameUsedByOther: '{ThisMac}已经在使用 {computer} 共享的同名文件夹 {name}。断开它即可腾出这个名称。',
    nameUsedByOwnShare: '{ThisMac}自己也共享了一个名为 {name} 的文件夹。停止共享它即可腾出这个名称。',

    stepTitle: '先在{thisMac}上完成一步',
    stepIntro: '共享文件夹位于 {root}，在你所有电脑上的位置都相同。创建它需要输入一次管理员密码。',
    macAsks: 'macOS 会用它自己的窗口询问；AutoByteus 永远看不到密码。',
    macAsksOn: 'macOS 会在 {thisMac} 上用它自己的窗口询问；AutoByteus 永远看不到密码。',
    closed: '密码窗口已关闭。没有做任何更改。',
    waitingPassword: '正在等待你在 macOS 窗口中输入密码…',
    runInTerminal: '请在{thisMac}的终端中运行下面的命令；它会在那里询问密码：',
    continues: '完成后会自动继续。',

    others: '其他电脑共享的文件夹',
    none: '还没有其他电脑共享文件夹。',
    noneHow: '要使用另一台电脑上的文件夹，请在那台电脑上共享它：设置 → 扩展 → 共享文件系统。如果那台电脑还没有与这台电脑配对，请先在“节点”中将它们配对。',
    free: '可用 {free}',
    connect: '连接', connecting: '正在连接…', connected: '已连接', copyPath: '复制路径',
    disconnect: '断开连接', disconnecting: '正在断开…', disconnectQ: '断开 {name}？',
    disconnectText: '文件保留在 {computer} 上。在这里工作的智能体会收到错误。',
    ended: '不再共享', endedLine: '{computer} · 在其中工作的智能体会收到错误', dismiss: '知道了',
    diskNotConnected: '磁盘未连接', notAllowedPill: 'macOS 不允许', notReachable: '无法访问',
    diskLost: '在 {disk} 重新连接到 {computer} 之前，在其中工作的智能体会收到错误；它会自动继续。',
    deniedHere: '在你于{where} 中允许之前，在其中工作的智能体会收到错误；它会自动继续。',
    deniedHereOn: '在你于 {computer} 的{where} 中允许之前，在其中工作的智能体会收到错误；它会自动继续。',
    deniedThere: '在 {computer} 上的 macOS 允许 AutoByteus 使用 {disk} 之前，在其中工作的智能体会收到错误；它会自动继续。',
    offThere: '在 {computer} 重新打开共享文件系统之前，在其中工作的智能体会收到错误；它会自动重新连接。',
    away: '在 {computer} 恢复之前，在其中工作的智能体会收到错误；它会自动重新连接。',
    itsDiskAway: '它的磁盘未连接',
    notAllowedThereShort: '那里的 macOS 不允许 AutoByteus 使用它的磁盘',
    offShort: '那里的共享文件系统已关闭',
    unreachableShort: '无法访问',
    theirDiskFull: '{computer} 的磁盘快满了：只剩 {free}。满了之后，在每台电脑上向 {name} 保存都会失败。',

    mine: '这台电脑共享的文件夹', mineOf: '{computer} 共享的文件夹',
    name: '名称', folder: '文件夹', browse: '浏览…', share: '共享', sharing: '正在共享…',
    newFolder: '新文件夹：共享时{thisMac}会创建它。',
    seeAt: '你的其他电脑会在 {path} 看到它。',
    seeUnder: '你的其他电脑会在 {root} 下看到它。',
    freeSpace: '可用空间', freeOf: '{disk} 上可用 {free}（共 {size}）',
    unknownDisk: '磁盘恢复后才能知道', unknownAllowed: 'macOS 允许后才能知道',
    path: '在你的电脑上的路径', connectedComputers: '已连接的电脑', noComputer: '还没有电脑',
    stop: '停止共享', stopping: '正在停止…', stopQ: '停止共享 {name}？',
    stopOne: '{computers} 会断开连接。在其中工作的智能体会收到错误。',
    stopMany: '{computers} 会断开连接。在其中工作的智能体会收到错误。',
    stopFiles: '文件保留在 {folder}。',
    keepMac: '请让{thisMac}保持唤醒并打开 AutoByteus：它睡眠或 AutoByteus 关闭时，你的其他电脑无法访问这个文件夹。',
    keepLinux: '请让{thisMac}保持开机并运行 AutoByteus：它关机时，你的其他电脑无法访问这个文件夹。',
    mineDiskAwayMac: '请将 {disk} 重新连接到{thisMac}。共享的文件夹在这个磁盘上，在此之前所有电脑都无法使用它。连接后共享会自动继续。',
    mineDiskAwayLinux: '请将 {disk} 重新挂载到 {mount}。共享的文件夹在这个磁盘上，在此之前所有电脑都无法使用它。挂载后共享会自动继续。',
    mineNotAllowed: '共享的文件夹在这个磁盘上，在此之前所有电脑都无法使用它。允许后共享会自动继续。',
    mineFolderGone: '{folder} 已不存在。请将它放回原处，或停止共享。',
    myDiskFull: '{disk} 快满了：只剩 {free}。满了之后，在每台电脑上向 {name} 保存都会失败。',
  },
};

let LANGUAGE = 'en';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
/** Chinese puts no space at a punctuation mark; a name or "Mac" beside one would leave it there. */
const tidy = (html) => html.replace(/ +(?=[。，、；：？！）”])/g, '').replace(/ {2,}/g, ' ').trim();
/** One sentence as HTML. A value is text; `{ html }` is a piece already made (a path, another sentence). */
const t = (key, values) => {
  const html = esc(TEXT[LANGUAGE][key]).replace(/\{(\w+)\}/g, (_, name) => {
    const value = values[name];
    return value && typeof value === 'object' ? value.html : esc(value);
  });
  return LANGUAGE === 'zh-CN' ? tidy(html) : html;
};
/** A path breaks between its folders, never inside a name that fits the line. */
const pathOf = (value) => ({ html: String(value ?? '').split(/(?<=\/)(?=.)/).map((part) => `<span class="seg">${esc(part)}</span>`).join('') });
const size = (bytes) => {
  if (bytes >= 1e12) return `${Math.round(bytes / 1e11) / 10} TB`;
  return bytes >= 1e9 ? `${Math.round(bytes / 1e9)} GB` : `${Math.round(bytes / 1e6)} MB`;
};

// Explicit owner requests close the posting permission until it is re-enabled in settings.
export function pausesComments(text) {
  const message = String(text || '').trim()
  if (/[?？]/u.test(message)) return false
  return /^(?:(?:以后|暂时|现在|先|请|你|我说了|我说过|我让你|我希望你|我跟你说过|你给我)[，, ]*)*(?:不要|不许|禁止|别)(?:你|再|去|主动|继续|在抖音上|在抖音|在评论区)*(?:发|写|发表|发布)?(?:作品(?:和|或|、))?评论(?:了|哈|哦|啊|吧)?[。！!，, ]*$/u.test(message)
}

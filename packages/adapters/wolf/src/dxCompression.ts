// DXArchive uses a private LZ packet format, followed optionally by DxLib
// Huffman coding. Both functions validate the size BEFORE allocating output.
export function unpackLz(input: Buffer, expected: number): Buffer {
  if (input.length < 9 || input.readUInt32LE(0) !== expected || input.readUInt32LE(4) !== input.length)
    throw new Error('DXArchive LZ 长度不匹配')
  const marker = input[8]
  const output = Buffer.allocUnsafe(expected)
  let src = 9,
    dst = 0
  while (src < input.length) {
    if (dst === expected) throw new Error('DXArchive LZ 数据过长')
    const literal = input[src++]
    if (literal !== marker) {
      output[dst++] = literal
      continue
    }
    if (src >= input.length) throw new Error('DXArchive LZ 转义截断')
    const token = input[src++]
    if (token === marker) {
      output[dst++] = marker
      continue
    }
    // One code point is reserved for a doubled (literal) marker.
    const tag = token > marker ? token - 1 : token
    const width = (tag & 3) + 1
    let length = 4 + (tag >> 3)
    if (tag & 4) length += input[src++] * 32
    if (width === 4 || src + width > input.length || dst + length > expected)
      throw new Error('DXArchive LZ 复制范围无效')
    const distance = input.readUIntLE(src, width) + 1
    src += width
    if (distance > dst) throw new Error('DXArchive LZ 回溯越界')
    // Overlap is intentional: a one-byte window also encodes a run.
    for (let n = 0; n < length; n++, dst++) output[dst] = output[dst - distance]
  }
  if (dst !== expected) throw new Error('DXArchive LZ 数据截断')
  return output
}

export function unpackHuffman(input: Buffer, limit: number, expected?: number): Buffer {
  // The size and 256 delta-coded weights use MSB first, unlike the body.
  let bit = 0
  function number(width: number) {
    if (bit + width > input.length * 8) throw new Error('DXArchive Huffman 头部截断')
    let value = 0
    for (let i = 0; i < width; i++, bit++) value = value * 2 + ((input[bit >> 3] >> (7 - (bit & 7))) & 1)
    return value
  }
  const size = number(number(6) + 1)
  const encoded = number(number(6) + 1)
  if (
    size > limit ||
    (expected !== undefined && size !== expected) ||
    encoded > input.length ||
    size > encoded * 8
  )
    throw new Error('DXArchive Huffman 长度无效')
  const weights = new Int32Array(511)
  for (let i = 0; i < 256; i++) {
    const width = (number(3) + 1) * 2
    const sign = number(1) ? -1 : 1
    weights[i] = (i === 0 ? 0 : weights[i - 1]) + sign * number(width)
    if (weights[i] < 0 || weights[i] > 65535) throw new Error('DXArchive Huffman 权重无效')
  }
  bit = Math.ceil(bit / 8) * 8
  if (bit / 8 + encoded !== input.length) throw new Error('DXArchive Huffman 码流长度不匹配')
  // Ties are resolved by the original node index, including zero weights.
  const queue = Array.from({ length: 256 }, (_, i) => i).sort((a, b) => weights[a] - weights[b])
  const children = new Uint16Array(511 * 2)
  for (let parent = 256; parent <= 510; parent++) {
    const [left, right] = queue.splice(0, 2)
    children[parent * 2] = left
    children[parent * 2 + 1] = right
    weights[parent] = weights[left] + weights[right]
    let at = queue.length
    while (at && weights[queue[at - 1]] > weights[parent]) at--
    queue.splice(at, 0, parent)
  }
  const output = Buffer.allocUnsafe(size)
  for (let i = 0; i < size; i++) {
    let node = 510
    while (node >= 256) {
      if (bit >= input.length * 8) throw new Error('DXArchive Huffman 数据截断')
      node = children[node * 2 + ((input[bit >> 3] >> (bit & 7)) & 1)]
      bit++
    }
    output[i] = node
  }
  return output
}

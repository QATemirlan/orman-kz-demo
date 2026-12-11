export function isValidBin(bin) {
  if (!/^[0-9]{2}(?:0[1-9]|1[0-2])[4-9][0-9]{7}$/.test(bin)) return false;
  const digits = Array.from(bin, Number);
  const checksum = shift => digits.slice(0, 11).reduce(
    (sum, digit, index) => sum + digit * (1 + (index + shift) % 11), 0,
  ) % 11;
  const first = checksum(0);
  return digits[11] === (first === 10 ? checksum(2) : first);
}

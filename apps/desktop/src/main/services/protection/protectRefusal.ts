/**
 * A reason why Protect will never accept this folder as it is, such as a `.git`
 * inside. Any other error can pass, for example a full disk, so the upgrade tries
 * those skills again at the next launch.
 * @example throw new ProtectRefusal('This is not a real folder.')
 */
export class ProtectRefusal extends Error {}

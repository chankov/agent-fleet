// Pi versions whose native find/ls/grep result shapes File Discovery has checked against the
// adapters (adapters.test.ts runs the real tools of the installed version). The worker refuses any
// other version: an unchecked shape could silently drop or invent candidates.
export const VERIFIED_PI_VERSIONS = Object.freeze(['1.1.0', '1.7.0', '1.10.0', '1.11.0']);

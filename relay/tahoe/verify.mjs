// Validate exact resulting state, including unchanged properties of the target.
export function verifyGroup(plan, after, handles, photo) {
  if (!after || after.gid !== plan.groupID || after.sender !== plan.sender) return false
  if (plan.action === 'leave') return plan.authorizeDeparture === true && after.departed === 1
  if (after.departed || after.title !== (plan.action === 'rename' ? plan.newName : plan.title)) return false
  let expected = plan.handles
  if (plan.action === 'remove') {
    if (!expected.includes(plan.member)) return false
    expected = expected.filter(handle => handle !== plan.member)
  } else if (plan.action === 'add') {
    if (expected.includes(plan.member)) return false
    expected = [...expected, plan.member].sort()
  } else if (plan.action === 'photo') {
    if (!photo || photo === plan.beforePhoto) return false
  } else if (plan.action !== 'rename' || plan.title === plan.newName) return false
  return JSON.stringify(handles) === JSON.stringify(expected)
}

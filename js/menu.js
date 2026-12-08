// Program Mode option catalogue. `match` is tested against the text the hub echoes
// when that option is highlighted, so the app can confirm where it is in the list.
export const OPTIONS = {
  selectBuoy:     { label: 'Select buoy to control',            match: /select\s*buoy/i },
  rotateStretch:  { label: 'Rotate/Stretch all buoys',          match: /rotate.*stretch/i },
  allToWps:       { label: 'All buoys to assigned WPs',         match: /assigned\s*WP/i },
  allToOperator:  { label: 'All buoys to operator',             match: /to\s*operator/i },
  wpFromBuoy:     { label: 'Create WP using buoy location',     match: /create\s*WP.*buoy/i },
  wpRangeBearing: { label: 'Create WP using range/bearing',     match: /create\s*WP.*range/i },
  storeWp:        { label: 'Store created WP (older firmware)', match: /store\s*created/i },
  assignWp:       { label: 'Assign WP to buoy',                 match: /assign\s*WP\s*to/i },
  createName:     { label: 'Create name',                       match: /create\s*name/i },
  nameBuoy:       { label: 'Assign name to buoy',               match: /name\s*to\s*buoy/i },
  nameWp:         { label: 'Assign name to WP',                 match: /name\s*to\s*WP/i },
  listWps:        { label: 'List WPs',                          match: /list\s*WP/i },
  absRel:         { label: 'Select absolute or relative WPs',   match: /(absolute|relative)\s*WP/i },
  absWps:         { label: 'Use absolute WPs (older firmware)', match: /absolute\s*WP/i },
  relWps:         { label: 'Use relative WPs (older firmware)', match: /relative\s*WP/i },
  originWp:       { label: 'Designate Origin WP',               match: /origin\s*WP/i },
  offsetWp:       { label: 'Designate Offset WP',               match: /offset\s*WP/i },
  deleteBuoy:     { label: 'Delete Buoy Entry',                 match: /delete\s*buoy/i },
  deleteWp:       { label: 'Delete WP Entry',                   match: /delete\s*WP/i },
  chipId:         { label: 'Display Chip ID, firmware, MAC',    match: /(chip|FW:|firmware|MAC:)/i },
  calibrate:      { label: 'Calibrate compass',                 match: /calibrat/i },
  factoryReset:   { label: 'Factory reset (erase all)',         match: /factory|erase/i },
  bindSpokes:     { label: 'Broadcast master MAC',              match: /broadcast|master\s*MAC/i },
  coarseFine:     { label: 'Coarse or fine inputs',             match: /coarse|fine/i },
  throttleRode:   { label: 'Change max throttle, anchor rode',  match: /throttle|rode/i },
  gains:          { label: 'Change control gains',              match: /gain/i },
  secondRow:      { label: 'Change second row data',            match: /second\s*row/i },
  appleAndroid:   { label: 'Configure for Apple or Android',    match: /configure\s*for|apple|android/i },
};

// Order from Baker's "Fleet Operating Instructions, Firmware 9.07" (July 9 2025), page 4.
// Press 4 shows "Press button-1/3 for options"; one press of 1 = first item, one press of 3 = last item.
export const PRESETS = {
  'fw907': {
    name: 'Firmware 9.07 (Baker manual, July 2025)',
    order: ['selectBuoy', 'rotateStretch', 'allToWps', 'allToOperator', 'wpFromBuoy', 'wpRangeBearing', 'assignWp',
      'createName', 'nameBuoy', 'nameWp', 'listWps', 'absRel', 'originWp', 'offsetWp', 'deleteBuoy', 'deleteWp',
      'chipId', 'calibrate', 'factoryReset', 'bindSpokes', 'coarseFine', 'throttleRode', 'gains', 'secondRow', 'appleAndroid'],
  },
  'csmyc': {
    name: 'Older list (CSMYC club slides, 24 items)',
    order: ['selectBuoy', 'assignWp', 'rotateStretch', 'allToWps', 'allToOperator', 'wpFromBuoy', 'wpRangeBearing',
      'storeWp', 'createName', 'nameBuoy', 'nameWp', 'absWps', 'relWps', 'originWp', 'offsetWp', 'chipId', 'calibrate',
      'factoryReset', 'bindSpokes', 'coarseFine', 'throttleRode', 'gains', 'secondRow', 'appleAndroid'],
  },
};

// Identify which option a line of hub text names (or null).
// Most specific keys are tested first so e.g. "Assign name to WP" isn't read as "Assign WP to buoy".
const MATCH_PRIORITY = ['nameBuoy', 'nameWp', 'createName', 'storeWp', 'wpRangeBearing', 'wpFromBuoy', 'assignWp',
  'allToWps', 'allToOperator', 'rotateStretch', 'selectBuoy', 'listWps', 'originWp', 'offsetWp', 'deleteBuoy',
  'deleteWp', 'calibrate', 'factoryReset', 'bindSpokes', 'coarseFine', 'throttleRode', 'gains', 'secondRow',
  'appleAndroid', 'absRel', 'chipId'];

export function identifyOption(line) {
  if (!line || line.length > 60) return null;
  if (/press\s*button|for options/i.test(line)) return null;
  for (const k of MATCH_PRIORITY) if (OPTIONS[k].match.test(line)) return k;
  return null;
}

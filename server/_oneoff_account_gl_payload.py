import xlrd, json
ws = xlrd.open_workbook(r'C:/Users/AaronWhitmer/Downloads/gl_account_numbers (20).xls').sheet_by_index(0)
rows = [ws.row_values(i) for i in range(1, ws.nrows)]
comms, skipped = [], []
for r in rows:
    if r[1] != 'Private': continue
    name, prim, undep = r[0].strip().rstrip('.'), r[4], r[8]
    if not prim or prim == '109500' or prim != undep:
        skipped.append((name, prim, undep)); continue
    comms.append({'name': name, 'payer': 'Private', 'buckets': [
        {'bucket': 'Primary Deposit', 'gl_new': prim}, {'bucket': 'Undeposited Funds', 'gl_new': undep}]})
base = {'companyHost': 'viva', 'syncDate': '11/01/2026', 'dryRun': True,
        'defaultOldCodes': {'Primary Deposit': ['109500'], 'Undeposited Funds': ['121003', '109500']}}
d = 'automation/data/account-gl-sync/'
json.dump({**base, 'communities': comms}, open(d + 'payload-all-private.json', 'w'), indent=2)
hs = [c for c in comms if c['name'].startswith('Hidden Springs')]
json.dump({**base, 'communities': hs}, open(d + 'payload-hidden-springs.json', 'w'), indent=2)
print(len(comms), 'communities;', 'skipped:', skipped)

#!/usr/bin/env python3
"""
Builds the sample bank statements used by the statement-import tests.

Output: src/modules/statements/__tests__/fixtures/
  text-statement.pdf      two pages, text layer, wrapped narrations (HDFC-style columns)
  locked-statement.pdf    the same file, password "1234"
  scanned-statement.pdf   page 1 as an image only (no text layer), for OCR
  sheet-statement.csv     SBI-style columns with a preamble above the header
  sheet-statement.xlsx / .xls   the same, converted with LibreOffice

All names, accounts and amounts are made up. Needs reportlab, Pillow,
pdftoppm (poppler) and libreoffice. Run: python3 scripts/make-statement-fixtures.py
"""
import csv
import os
import subprocess
import tempfile

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader

OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'modules', 'statements', '__tests__', 'fixtures')
os.makedirs(OUT, exist_ok=True)

OPENING = 52000.00
# date (dd/mm/yy), narration, ref, withdrawal, deposit
TXNS = [
    ('01/11/26', 'UPI-SWIGGY-SWIGGY8@YBL-YESB0YBLUPI-431234567890-PAYMENT FROM PHONE', '0000431234567890', 452.00, None),
    ('01/11/26', 'NEFT CR-ICIC0000001-ACME TECHNOLOGIES PVT LTD-SALARY NOV 2026', 'ICICN26305123456', None, 85000.00),
    ('02/11/26', 'POS 416021XXXXXX1234 HP PETROL PUMP KORAMANGALA', '0000000000000001', 2300.00, None),
    ('03/11/26', 'UPI-ZOMATO LTD-ZOMATO@HDFCBANK-HDFC0000001-431299990000-ORDER', '0000431299990000', 689.50, None),
    ('04/11/26', 'ACH D- TP ACH NETFLIX ENTERTAINMENT-1234567', '0000001234567', 649.00, None),
    ('05/11/26', 'UPI-BIGBASKET-BIGBASKET@ICICI-ICIC0000002-431300001111-GROCERY', '0000431300001111', 1874.25, None),
    ('05/11/26', 'ATW-416021XXXXXX1234-S1ANBG12-BANGALORE', '0000000000004321', 5000.00, None),
    ('06/11/26', 'UPI-UBER INDIA-UBER.RIDES@AXISBANK-UTIB0000003-431311112222-RIDE', '0000431311112222', 312.00, None),
    ('07/11/26', 'IMPS-431322223333-RAHUL SHARMA-SBIN0001234-XXXXXXX9876-DINNER SPLIT', '0000431322223333', None, 1200.00),
    ('08/11/26', 'BESCOM ELECTRICITY BILL PAYMENT BILLDESK', '0000000000005555', 1430.00, None),
    ('09/11/26', 'UPI-AMAZON PAY-AMAZON@APL-UTIB0000004-431333334444-SHOPPING', '0000431333334444', 2599.00, None),
    ('10/11/26', 'NEFT DR-HDFC0000123-SUNRISE APARTMENTS RENT-NOV', 'N314260012345678', 25000.00, None),
    ('11/11/26', 'UPI-APOLLO PHARMACY-APOLLO@YBL-YESB0YBLUPI-431344445555-MEDS', '0000431344445555', 845.00, None),
    ('12/11/26', 'UPI-CHAI POINT-CHAIPOINT@PAYTM-PYTM0123456-431355556666-TEA', '0000431355556666', 60.00, None),
    ('13/11/26', 'ZERODHA BROKING LTD NSE CLEARING', '0000000000006666', 10000.00, None),
    ('14/11/26', 'INT.PD:XXXXXX1234:01-08-2026 TO 31-10-2026', '0000000000007777', None, 412.37),
    ('15/11/26', 'UPI-MR K VENKATESH-9876543210@YBL-YESB0YBLUPI-431366667777-MISC', '0000431366667777', 150.00, None),
    ('16/11/26', 'UPI-IRCTC-IRCTC@SBI-SBIN0000005-431377778888-TICKET', '0000431377778888', 1765.40, None),
    ('17/11/26', 'UPI-STEAM GAMES-STEAMGAMES@ICICI-ICIC0000006-431388889999-GAME', '0000431388889999', 899.00, None),
    ('18/11/26', 'UPI-DMART-DMART@YBL-YESB0YBLUPI-431399990001-GROCERY', '0000431399990001', 3120.80, None),
    ('19/11/26', 'UPI-OLA CABS-OLACABS@AXL-UTIB0000007-431400001112-RIDE', '0000431400001112', 248.00, None),
    ('20/11/26', 'NEFT CR-UPWORK ESCROW INC-FREELANCE PAYMENT INVOICE 42', 'CITIN26324000111', None, 18500.00),
    ('21/11/26', 'UPI-STARBUCKS-STARBUCKS@HDFCBANK-HDFC0000008-431411112223-COFFEE', '0000431411112223', 420.00, None),
    ('22/11/26', 'UPI-JIO RECHARGE-JIO@SBI-SBIN0000009-431422223334-PREPAID', '0000431422223334', 299.00, None),
    ('23/11/26', 'UPI-MYNTRA-MYNTRA@ICICI-ICIC0000010-431433334445-ORDER', '0000431433334445', 1999.00, None),
    ('24/11/26', 'UPI-PRIYA NAIR-PRIYA.N@OKAXIS-UTIB0000011-431444445556-BIRTHDAY GIFT', '0000431444445556', 2000.00, None),
    ('25/11/26', 'UPI-BLINKIT-BLINKIT@YBL-YESB0YBLUPI-431455556667-GROCERY', '0000431455556667', 534.00, None),
    ('26/11/26', 'UPI-BOOKMYSHOW-BMS@ICICI-ICIC0000012-431466667778-MOVIE', '0000431466667778', 760.00, None),
    ('27/11/26', 'UPI-RAPIDO-RAPIDO@YBL-YESB0YBLUPI-431477778889-RIDE', '0000431477778889', 89.00, None),
    ('28/11/26', 'UPI-SWIGGY INSTAMART-SWIGGYIM@YBL-YESB0YBLUPI-431488889990-GROCERY', '0000431488889990', 712.00, None),
]


def balances():
    bal = OPENING
    out = []
    for t in TXNS:
        bal = round(bal - (t[3] or 0) + (t[4] or 0), 2)
        out.append(bal)
    return out


def money(v):
    return '' if v is None else f'{v:,.2f}'


def wrap(text, width):
    lines, cur = [], ''
    for word in text.replace('-', '- ').split(' '):
        if len(cur) + len(word) > width and cur:
            lines.append(cur.rstrip())
            cur = ''
        cur += word if word.endswith('-') else word + ' '
    if cur.strip():
        lines.append(cur.rstrip())
    return [l.replace('- ', '-') for l in lines]


def draw_statement(path, encrypt=None, rows=None):
    rows = rows if rows is not None else list(range(len(TXNS)))
    c = canvas.Canvas(path, pagesize=A4, encrypt=encrypt)
    w, h = A4
    bals = balances()
    cols = [28, 78, 268, 358, 402, 462, 522]  # Date, Narration, Ref, Value Dt, Withdrawal, Deposit, Balance (right edges for amounts)

    def header(page):
        c.setFont('Helvetica-Bold', 13)
        c.drawString(28, h - 40, 'SAMPLE BANK LTD')
        c.setFont('Helvetica', 8)
        c.drawString(28, h - 55, 'Statement of account  01/11/2026 to 30/11/2026')
        c.drawString(28, h - 66, 'A/C No: XXXXXXXX1234   Customer: A N OTHER   Currency: INR')
        c.drawString(28, h - 77, f'Opening Balance: {money(OPENING)}      Page {page}')
        y = h - 100
        c.setFont('Helvetica-Bold', 7.5)
        c.drawString(cols[0], y, 'Date')
        c.drawString(cols[1], y, 'Narration')
        c.drawString(cols[2], y, 'Chq./Ref.No.')
        c.drawString(cols[3], y, 'Value Dt')
        c.drawRightString(cols[4] + 52, y, 'Withdrawal Amt.')
        c.drawRightString(cols[5] + 52, y, 'Deposit Amt.')
        c.drawRightString(cols[6] + 52, y, 'Closing Balance')
        c.line(28, y - 4, w - 20, y - 4)
        return y - 16

    page = 1
    y = header(page)
    c.setFont('Helvetica', 7.5)
    for i in rows:
        d, narr, ref, wd, dep = TXNS[i]
        parts = wrap(narr, 42)
        if y - 10 * len(parts) < 60:
            c.drawString(28, 40, 'Contd...')
            c.showPage()
            page += 1
            y = header(page)
            c.setFont('Helvetica', 7.5)
        c.drawString(cols[0], y, d)
        c.drawString(cols[1], y, parts[0])
        c.drawString(cols[2], y, ref)
        c.drawString(cols[3], y, d)
        if wd is not None:
            c.drawRightString(cols[4] + 52, y, money(wd))
        if dep is not None:
            c.drawRightString(cols[5] + 52, y, money(dep))
        c.drawRightString(cols[6] + 52, y, money(bals[i]))
        for extra in parts[1:]:
            y -= 10
            c.drawString(cols[1], y, extra)
        y -= 14
        if i == 14 and page == 1:
            # force a page break mid-statement
            y = 0
    c.setFont('Helvetica-Bold', 8)
    c.drawString(28, max(y - 10, 50), f'Closing Balance: {money(bals[rows[-1]])}   ** End of statement **')
    c.save()


def main():
    text_pdf = os.path.join(OUT, 'text-statement.pdf')
    draw_statement(text_pdf)
    draw_statement(os.path.join(OUT, 'locked-statement.pdf'), encrypt='1234')

    # Scanned: first 8 rows, rendered to an image and wrapped in an image-only PDF.
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, 'src.pdf')
        draw_statement(src, rows=list(range(8)))
        subprocess.run(['pdftoppm', '-r', '200', '-png', '-f', '1', '-l', '1', src, os.path.join(tmp, 'p')], check=True)
        png = [f for f in os.listdir(tmp) if f.endswith('.png')][0]
        img = ImageReader(os.path.join(tmp, png))
        c = canvas.Canvas(os.path.join(OUT, 'scanned-statement.pdf'), pagesize=A4)
        c.drawImage(img, 0, 0, width=A4[0], height=A4[1])
        c.save()

    # Spreadsheet: SBI-style, with a preamble, Debit/Credit columns, dd Mon yyyy dates.
    months = {'11': 'Nov'}
    bals = balances()
    csv_path = os.path.join(OUT, 'sheet-statement.csv')
    with open(csv_path, 'w', newline='') as f:
        wr = csv.writer(f)
        wr.writerow(['Account Name', 'A N OTHER'])
        wr.writerow(['Account Number', 'XXXXXXX5678'])
        wr.writerow(['Statement From', '01-11-2026 to 30-11-2026'])
        wr.writerow([])
        wr.writerow(['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'])
        for i, (d, narr, ref, wd, dep) in enumerate(TXNS[:12]):
            dd, mm, yy = d.split('/')
            ds = f'{dd} {months[mm]} 20{yy}'
            wr.writerow([ds, ds, narr, ref, money(wd), money(dep), money(bals[i])])
        wr.writerow([])
        wr.writerow(['**This is a computer generated statement**'])
    for fmt in ('xlsx', 'xls'):
        subprocess.run(['libreoffice', '--headless', '--convert-to', fmt, '--outdir', OUT, csv_path],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print('fixtures written to', os.path.abspath(OUT))


if __name__ == '__main__':
    main()

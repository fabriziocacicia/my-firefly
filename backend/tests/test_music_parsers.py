from datetime import date
import unittest

from app.services.music_parsers import (
    MusicReceiptParseError,
    allocate_cents_proportionally,
    extract_receipt_text,
    parse_music_receipt,
    rtf_to_text,
)


ANONYMIZED_TRAXSOURCE_RTF = (
    r"""{\rtf1\ansi\ansicpg1252\cocoartf2908
{\fonttbl\f0\fnil\fcharset0 HelveticaNeue;\f1\fswiss\fcharset0 ArialMT;\f2\fswiss\fcharset0 Arial-BoldMT;}
{\colortbl;\red255\green255\blue255;\red0\green0\blue0;}
{\*\expandedcolortbl;;\cssrgb\c0\c0\c0;}
\f0\fs24 From: Traxsource <orders@example.com>\
Subject: Purchase Receipt from Traxsource.com\
Date: 17 November 2026 at 17:35:24 CET\
To: buyer@example.com\
\f2\b Itemized Receipt\
Hi Listener,\
Thank You for your purchase!\
{\field{\*\fldinst{HYPERLINK "https://www.traxsource.com/downloads"}}{\fldrslt Download Now}}\
Details:\
Order Number: txn_01exampleorder0001\
Purchased on: Nov 17th, 2026\
\pard\intbl \f2\b Bon Bini EP\cell \'a0\cell \row
\pard\intbl \f1\b0 Artist A - OK - Cool - Aight feat. Vocalist - Cool Label \cell \'a0 \f2\b $2.24\cell \row
\pard\intbl \f2\b Release 2\cell \'a0\cell \row
\pard\intbl \f1\b0 Artist B - Track Two (Extended Remix) - Label B \cell \'a0 $2.24\cell \row
\pard\intbl \f2\b Ch\'e1 Revela\'e7\'e3o\cell \'a0\cell \row
\pard\intbl \f1\b0 Artist C - Toc Toc (Original Mix) - Label C \cell \'a0 $2.24\cell \row
"""
    + "".join(
        rf"\pard\intbl \f2\b Release {i}\cell \'a0\cell \row" "\n"
        rf"\pard\intbl \f1\b0 Artist {i} - Track {i} (Original Mix) - Label {i} \cell \'a0 $2.24\cell \row" "\n"
        for i in range(4, 15)
    )
    + r"""Discount: -$9.38\
Order Total (USD): $21.98\
Subtotal (EUR): \'8019.98\
Tax (EUR): \'804.40\
Total (EUR): \'8024.38\
\uc0\u8232 Thanks for using Traxsource!\
}"""
)


ANONYMIZED_TRAXSOURCE_PASTE = """
Itemized Receipt
Hi Listener,
Thank You for your purchase!
[Download Now](https://www.traxsource.com/downloads)
Details:
Order Number: txn_01exampleorder0002
Purchased on: Nov 17th, 2026
Bon Bini EP
Artist A - OK - Cool - Aight feat. Vocalist - Cool Label
$2.24
Release 2
Artist B - Track Two (Extended Remix) - Label B
$2.24
Chá Revelação
Artist C - Toc Toc (Original Mix) - Label C
$2.24
""" + "\n".join(
    f"Release {i}\nArtist {i} - Track {i} (Original Mix) - Label {i}\n$2.24"
    for i in range(4, 15)
) + """
Discount: -$9.38
Order Total (USD): $21.98
Subtotal (EUR): €19.98
Tax (EUR): €4.40
Total (EUR): €24.38
Download your music
Thanks for using Traxsource!
"""


def _build_beatport_paste() -> str:
    blocks = []
    for i in range(1, 27):
        price = "€1.49" if 14 <= i <= 18 else "€1.50"
        blocks.append(f"{10000000 + i}\nTrack Title {i}\nArtist {i}\nFLAC\n{price}")
    return (
        "Receipt\n"
        "Beatport LLC\n"
        "Invoice Number:\n"
        "#99001122\n"
        "Purchase Date:\n"
        "11/01/2026 12:03:36 AM\n"
        "Account Username:\n"
        "example_dj\n"
        "Tracks\n"
        + "\n".join(blocks)
        + "\nSubtotal\n€38.95\nDiscounts\n-€16.69\nVAT\n€8.57\nCredit\n-€0.00\nTotal\n€47.52\n"
        "This email was sent to [user@example.com](mailto:user@example.com)\n"
    )


class MusicParserTests(unittest.TestCase):
    def test_allocate_cents_proportionally_invariants(self):
        self.assertEqual(allocate_cents_proportionally(100, []), [])
        self.assertEqual(allocate_cents_proportionally(0, [100, 200]), [0, 0])

        # Beatport 26-track receipt: 21x 150 + 5x 149 -> 4752
        bp_weights = [149 if 13 <= i <= 17 else 150 for i in range(26)]
        bp_alloc = allocate_cents_proportionally(4752, bp_weights)
        self.assertEqual(sum(bp_alloc), 4752)
        self.assertEqual(len(bp_alloc), 26)
        self.assertTrue(all(v in (181, 182, 183) for v in bp_alloc))
        self.assertEqual(bp_alloc.count(183), 21)
        self.assertEqual(bp_alloc.count(182), 4)
        self.assertEqual(bp_alloc.count(181), 1)

        # Traxsource 14-track equal weights -> 2438
        tx_alloc = allocate_cents_proportionally(2438, [224] * 14)
        self.assertEqual(sum(tx_alloc), 2438)
        self.assertEqual(tx_alloc.count(175), 2)
        self.assertEqual(tx_alloc.count(174), 12)

        # Mixed weights & odd totals
        for total in (500, 100, 1):
            alloc = allocate_cents_proportionally(total, [99, 199, 249])
            self.assertEqual(sum(alloc), total)
            self.assertTrue(all(x >= 0 for x in alloc))

        # Zero weights fall back to equal split
        self.assertEqual(allocate_cents_proportionally(10, [0, 0, 0]), [4, 3, 3])

        with self.assertRaises(ValueError):
            allocate_cents_proportionally(-1, [100])
        with self.assertRaises(ValueError):
            allocate_cents_proportionally(100, [-5, 10])

    def test_rtf_to_text_and_extract_receipt_text_formats(self):
        plain = rtf_to_text(ANONYMIZED_TRAXSOURCE_RTF)
        self.assertIn("Date: 17 November 2026 at 17:35:24 CET", plain)
        self.assertIn("Download Now", plain)
        self.assertNotIn("HYPERLINK", plain)
        self.assertIn("Chá Revelação", plain)
        self.assertIn("Total (EUR): €24.38", plain)

        # .txt normalization (CRLF + NBSP)
        txt = extract_receipt_text(
            file_bytes="Line 1\r\nLine\u00a02\rLine 3".encode("utf-8"),
            filename="receipt.txt",
        )
        self.assertEqual(txt, "Line 1\nLine 2\nLine 3")

        # .eml text/plain preserves Date header
        eml_plain = (
            b"From: store@example.com\r\n"
            b"Date: Tue, 17 Nov 2026 17:35:24 +0100\r\n"
            b"Content-Type: text/plain; charset=utf-8\r\n\r\n"
            b"Order Number: txn_eml1\r\nTotal (EUR): \xe2\x82\xac5.00\r\n"
        )
        extracted_eml = extract_receipt_text(file_bytes=eml_plain, filename="order.eml")
        self.assertIn("Date: Tue, 17 Nov 2026 17:35:24 +0100", extracted_eml)
        self.assertIn("Total (EUR): €5.00", extracted_eml)

        # .eml HTML-only fallback
        eml_html = (
            b"From: store@example.com\r\n"
            b"Date: Tue, 17 Nov 2026 17:35:24 +0100\r\n"
            b"Content-Type: text/html; charset=utf-8\r\n\r\n"
            b"<html><body><p>Itemized Receipt</p><p>Total (EUR): &euro;5.00</p></body></html>"
        )
        extracted_html = extract_receipt_text(file_bytes=eml_html, filename="order.eml")
        self.assertIn("Itemized Receipt", extracted_html)
        self.assertIn("€5.00", extracted_html)

    def test_traxsource_rtf_and_paste_parsing(self):
        parsed_rtf = parse_music_receipt(
            "traxsource",
            file_bytes=ANONYMIZED_TRAXSOURCE_RTF.encode("ascii"),
            filename="receipt.rtf",
        )
        self.assertEqual(parsed_rtf.provider, "traxsource")
        self.assertEqual(parsed_rtf.purchase_date, date(2026, 11, 17))
        self.assertEqual(parsed_rtf.purchase_time, "17:35")
        self.assertEqual(parsed_rtf.external_order_id, "txn_01exampleorder0001")
        self.assertEqual(parsed_rtf.total_cents, 2438)
        self.assertEqual(len(parsed_rtf.tracks), 14)
        self.assertEqual(sum(t.amount_cents for t in parsed_rtf.tracks), 2438)
        # Trailing label stripped, internal " - " preserved
        self.assertEqual(
            parsed_rtf.tracks[0].track_name,
            "Artist A - OK - Cool - Aight feat. Vocalist",
        )
        self.assertEqual(parsed_rtf.tracks[0].artist, "Artist A")
        self.assertEqual(parsed_rtf.tracks[0].title, "OK - Cool - Aight feat. Vocalist")

        parsed_paste = parse_music_receipt("traxsource", raw_text=ANONYMIZED_TRAXSOURCE_PASTE)
        self.assertEqual(parsed_paste.purchase_date, date(2026, 11, 17))
        self.assertIsNone(parsed_paste.purchase_time)
        self.assertEqual(parsed_paste.external_order_id, "txn_01exampleorder0002")
        self.assertEqual(parsed_paste.total_cents, 2438)
        self.assertEqual(len(parsed_paste.tracks), 14)
        self.assertEqual(sum(t.amount_cents for t in parsed_paste.tracks), 2438)

    def test_traxsource_mixed_prices_allocate_proportionally(self):
        mixed = """
        Order Number: txn_mix1
        Purchased on: Nov 18th, 2026
        Release One
        Artist One - Track One - Label One
        $1.99
        Release Two
        Artist Two - Track Two - Label Two
        $2.49
        Total (EUR): €4.00
        """
        parsed = parse_music_receipt("traxsource", raw_text=mixed)
        self.assertEqual(len(parsed.tracks), 2)
        self.assertEqual(sum(t.amount_cents for t in parsed.tracks), 400)
        self.assertLess(parsed.tracks[0].amount_cents, parsed.tracks[1].amount_cents)

    def test_beatport_paste_parsing_and_dst_conversion(self):
        parsed = parse_music_receipt("beatport", raw_text=_build_beatport_paste())
        self.assertEqual(parsed.provider, "beatport")
        self.assertEqual(parsed.purchase_date, date(2026, 11, 1))
        self.assertEqual(parsed.purchase_time, "01:03")  # 12:03 AM UTC -> 01:03 CET
        self.assertEqual(parsed.external_order_id, "99001122")
        self.assertEqual(parsed.total_cents, 4752)
        self.assertEqual(len(parsed.tracks), 26)
        self.assertEqual(sum(t.amount_cents for t in parsed.tracks), 4752)
        self.assertEqual(parsed.tracks[0].track_name, "Artist 1 - Track Title 1")
        self.assertEqual(parsed.tracks[0].artist, "Artist 1")
        self.assertEqual(parsed.tracks[0].title, "Track Title 1")
        self.assertEqual(parsed.tracks[0].audio_format, "FLAC")

        # Summer CEST (+02:00) conversion
        summer_receipt = (
            "Invoice Number: #88001122\n"
            "Purchase Date: 07/15/2026 02:30:00 PM\n"
            "Tracks\n"
            "123456\nSummer Anthem\nDJ Example\nWAV\n€2.00\n"
            "Subtotal\n€2.00\nTotal\n€2.44\n"
        )
        parsed_summer = parse_music_receipt("beatport", raw_text=summer_receipt)
        self.assertEqual(parsed_summer.purchase_date, date(2026, 7, 15))
        self.assertEqual(parsed_summer.purchase_time, "16:30")
        self.assertEqual(parsed_summer.tracks[0].audio_format, "WAV")
        self.assertEqual(parsed_summer.tracks[0].amount_cents, 244)

    def test_unsupported_or_invalid_inputs_raise_parse_error(self):
        for provider in ("qobuz", "bandcamp"):
            with self.assertRaises(MusicReceiptParseError):
                parse_music_receipt(provider, raw_text="Order something")

        with self.assertRaises(MusicReceiptParseError):
            parse_music_receipt("beatport", raw_text="   ")

        with self.assertRaises(MusicReceiptParseError):
            parse_music_receipt("traxsource", raw_text="Hello world without receipt data")

    def test_rtf_surrogate_pair_emoji_and_out_of_range_unicode(self):
        rtf = r"{\rtf1\ansi Hello \u-10179?\u-9146? \u99999999? World}"
        text = rtf_to_text(rtf)
        self.assertIn("Hello", text)
        self.assertIn("World", text)
        self.assertIn("\U0001f446", text)
        # Must be valid UTF-8 with no lone surrogates
        text.encode("utf-8")

    def test_html_table_eml_beatport_receipt_parses_tracks(self):
        eml_bytes = (
            b"Subject: Receipt\r\n"
            b"Date: Sun, 01 Nov 2026 00:03:36 +0000\r\n"
            b"Content-Type: text/html; charset=utf-8\r\n\r\n"
            b"<html><body>"
            b"<p>Invoice Number: #55443322</p>"
            b"<p>Purchase Date: 11/01/2026 12:03:36 AM</p>"
            b"<p>Tracks</p>"
            b"<table><tr><td>123456</td><td>Total Science Track</td><td>Total Science</td><td>FLAC</td><td>\xe2\x82\xac1.50</td></tr>"
            b"<tr><td>789012</td><td>Vatican Groove</td><td>Vatican Shadow</td><td>WAV</td><td>\xe2\x82\xac1.50</td></tr></table>"
            b"<p>Subtotal</p><p>\xe2\x82\xac3.00</p>"
            b"<p>Total</p><p>\xe2\x82\xac3.66</p>"
            b"</body></html>"
        )
        parsed = parse_music_receipt("beatport", file_bytes=eml_bytes, filename="receipt.eml")
        self.assertEqual(parsed.external_order_id, "55443322")
        self.assertEqual(parsed.total_cents, 366)
        self.assertEqual(
            [t.track_name for t in parsed.tracks],
            ["Total Science - Total Science Track", "Vatican Shadow - Vatican Groove"],
        )

    def test_beatport_invalid_calendar_date_and_italian_email_header_do_not_crash(self):
        bad_beatport = (
            "Date: 17 novembre 2026 at 17:35:24 CET\n"
            "Purchase Date: 02/30/2026 12:00:00 AM\n"
            "Tracks\n"
            "123\nTrack\nArtist\nFLAC\n€1.50\n"
            "Total\n€1.83\n"
        )
        with self.assertRaises(MusicReceiptParseError):
            parse_music_receipt("beatport", raw_text=bad_beatport)

    def test_traxsource_track_without_release_header_and_cest_offset(self):
        receipt = (
            "Date: 15 July 2026 at 14:30:00 CEST\n"
            "Order Number: txn_no_rel\n"
            "Purchased on: Jul 15th, 2026\n"
            "DJ Example - Deep Cut - Cool Label\n"
            "$2.00\n"
            "Total (EUR): €2.44\n"
        )
        parsed = parse_music_receipt("traxsource", raw_text=receipt)
        self.assertEqual(parsed.purchase_date, date(2026, 7, 15))
        self.assertEqual(parsed.purchase_time, "14:30")
        self.assertEqual(len(parsed.tracks), 1)
        self.assertEqual(parsed.tracks[0].track_name, "DJ Example - Deep Cut")
        self.assertEqual(parsed.tracks[0].amount_cents, 244)


if __name__ == "__main__":
    unittest.main()

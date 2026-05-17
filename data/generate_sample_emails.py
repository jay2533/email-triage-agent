import csv
from pathlib import Path

OUTPUT_CSV = Path(__file__).parent / "sample_emails.csv"

EMAILS = [
    {
        "id": "enron_00001",
        "from": "jeff.skilling@enron.com",
        "to": "kenneth.lay@enron.com",
        "cc": "richard.causey@enron.com, greg.whalley@enron.com",
        "subject": "URGENT: Catastrophic Grid Failure - Pacific Northwest Interconnect DOWN",
        "date": "Mon, 13 Aug 2001 14:32:08 -0700",
        "body": (
            "Ken,\n\n"
            "We have a critical situation unfolding right now and I need your immediate attention. "
            "At 2:14 PM Pacific time, the BPA Northern Intertie experienced a cascading failure that "
            "has taken approximately 4,200 MW of generation capacity offline across our Pacific "
            "Northwest portfolio. This is NOT a drill and is not a minor outage.\n\n"
            "Current impact assessment:\n"
            "- Three of our largest industrial customers (Boeing, Microsoft, and Weyerhaeuser) are "
            "reporting service degradation\n"
            "- We are looking at potential exposure of $18-22 million in real-time market "
            "imbalance charges if we cannot procure replacement power within the next 90 minutes\n"
            "- CAISO is threatening emergency Stage 3 declarations which will trigger our force "
            "majeure clauses on 47 separate counterparty contracts\n"
            "- Initial root cause appears to be a relay protection failure at the Custer "
            "substation, but we are still investigating\n\n"
            "I have already mobilized the West Power desk and our risk team is on standby. However, "
            "we need executive sign-off in the next 30 minutes on whether to declare force majeure "
            "to our counterparties or attempt to cover positions through spot purchases at what will "
            "almost certainly be punitive prices ($800+/MWh range).\n\n"
            "Please call my direct line as soon as you see this. I am pulling Mark Frevert and Dave "
            "Delainey into a war room on the 19th floor. This needs to escalate to you and the board "
            "TODAY.\n\n"
            "Jeff"
        ),
    },
    {
        "id": "enron_00002",
        "from": "patricia.morrison@dynegy.com",
        "to": "sara.shackleton@enron.com",
        "cc": "louise.kitchen@enron.com",
        "subject": "Request: Meeting to discuss Q4 2001 energy supply contracts",
        "date": "Tue, 21 Aug 2001 10:15:42 -0500",
        "body": (
            "Hi Sara,\n\n"
            "Hope you are doing well after the conference last month. I wanted to reach out to "
            "schedule a working session between our two teams to begin negotiations on the Q4 2001 "
            "energy supply contracts. As you know, our existing master agreement expires on "
            "December 31st and we would like to have new terms locked in well before the holiday "
            "blackout period.\n\n"
            "Specifically, we would like to discuss:\n"
            "1. Pricing structure for baseload power deliveries at the SP-15 hub\n"
            "2. Renewal of the tolling agreement on the Moss Landing units\n"
            "3. Expansion of the ancillary services arrangement we piloted in Q2\n"
            "4. Updated credit terms reflecting our recent S&P upgrade\n\n"
            "Dynegy can host at our Houston office, or we are happy to come to Enron's offices, "
            "whichever is more convenient. Ideally we would block two or three hours for the "
            "initial session. I am hoping we can find a slot during the second week of September - "
            "the 10th, 11th, or 12th all work well on my side, and I have flexibility in the "
            "morning or afternoon.\n\n"
            "I will bring our commercial team including Chuck Watson and our new VP of "
            "structured products. Please let me know who from your side should be on the invite "
            "and I will send a calendar hold once you confirm a date that works.\n\n"
            "Looking forward to working together on this.\n\n"
            "Best regards,\n"
            "Patricia Morrison\n"
            "Director, Wholesale Trading\n"
            "Dynegy Inc."
        ),
    },
    {
        "id": "enron_00003",
        "from": "robert.hayes@ferc.gov",
        "to": "richard.sanders@enron.com",
        "cc": "mark.haedicke@enron.com",
        "subject": "Response required: FERC Order 2001-EL-114 filing deadline next Wednesday",
        "date": "Wed, 05 Sep 2001 09:42:18 -0400",
        "body": (
            "Mr. Sanders,\n\n"
            "This communication is to formally remind Enron Power Marketing of the upcoming "
            "filing deadline associated with FERC Order 2001-EL-114, which requires a written "
            "response from your organization no later than 5:00 PM Eastern on Wednesday, "
            "September 12, 2001.\n\n"
            "The Commission requires the following items as part of your response package:\n\n"
            "1. A detailed accounting of all bilateral transactions executed between Enron Power "
            "Marketing and any California-based load-serving entity during the period of "
            "January 1, 2000 through June 30, 2001.\n"
            "2. Documentation showing compliance with Order 888 open-access transmission tariff "
            "requirements for the named transactions.\n"
            "3. Copies of any internal correspondence referencing the trading strategies "
            "internally code-named 'Death Star', 'Get Shorty', or 'Fat Boy'.\n"
            "4. A sworn certification from a corporate officer attesting to the completeness and "
            "accuracy of the production.\n\n"
            "Failure to respond by the stated deadline may result in the Commission proceeding by "
            "default and imposing sanctions including civil penalties of up to $1 million per day "
            "of non-compliance, as authorized under Section 316A of the Federal Power Act.\n\n"
            "Please confirm receipt of this notice and your intended date of submission at your "
            "earliest convenience. If you require any clarification on the scope of items "
            "requested, my direct line is 202-502-8147.\n\n"
            "Regards,\n"
            "Robert Hayes\n"
            "Senior Staff Attorney\n"
            "Office of Enforcement\n"
            "Federal Energy Regulatory Commission"
        ),
    },
    {
        "id": "enron_00004",
        "from": "notifications@caiso.com",
        "to": "westdesk@enron.com",
        "cc": "",
        "subject": "CAISO Daily Market Notice - September 7, 2001",
        "date": "Fri, 07 Sep 2001 06:00:00 -0700",
        "body": (
            "This is an automated daily market notice from the California Independent System "
            "Operator. The following information is provided for informational purposes only and "
            "does not require any action on the part of recipients.\n\n"
            "MARKET CONDITIONS FOR TRADE DATE September 7, 2001:\n\n"
            "Forecasted peak load: 38,420 MW (expected at HE17)\n"
            "Available generation: 44,180 MW\n"
            "Operating reserve margin: 15.0%\n"
            "Anticipated system condition: NORMAL\n\n"
            "TRANSMISSION INFORMATION:\n"
            "- Path 15 northbound limit: 3,900 MW (no derate)\n"
            "- Path 26 southbound limit: 4,000 MW (no derate)\n"
            "- COI limit: 4,800 MW (no derate)\n"
            "- No planned transmission outages affecting major interties\n\n"
            "ANCILLARY SERVICES REQUIREMENTS:\n"
            "- Regulation Up: 350 MW\n"
            "- Regulation Down: 350 MW\n"
            "- Spinning Reserve: 1,300 MW\n"
            "- Non-Spinning Reserve: 1,300 MW\n"
            "- Replacement Reserve: 650 MW\n\n"
            "MARKET TIMELINE:\n"
            "Day-ahead market closes at 10:00 AM\n"
            "Hour-ahead markets follow standard schedule\n"
            "Real-time imbalance settlement as published\n\n"
            "This message is generated automatically. Please direct any questions to the CAISO "
            "Customer Service desk during normal business hours at 916-351-4400. To modify your "
            "subscription preferences, log in to the CAISO Market Participant Portal.\n\n"
            "California ISO Market Operations"
        ),
    },
    {
        "id": "enron_00005",
        "from": "tim.belden@enron.com",
        "to": "westdesk-all@enron.com",
        "cc": "john.lavorato@enron.com",
        "subject": "Need to schedule team meeting: West Coast transmission capacity review",
        "date": "Mon, 10 Sep 2001 16:48:33 -0700",
        "body": (
            "Team,\n\n"
            "We need to get the whole West desk together for a working session on transmission "
            "capacity planning for the upcoming winter peak season. With the recent BPA "
            "reservations changes and ongoing congestion issues on Path 15 and the COI, I think "
            "it is critical we align on positioning before the October bid window opens.\n\n"
            "Topics I want to cover in the meeting:\n\n"
            "1. Review of current firm transmission rights across all major Western paths "
            "(Path 15, Path 26, COI, NOB, IPP-DC, Palo Verde)\n"
            "2. Discussion of upcoming ATC postings and our bidding strategy for the September "
            "30 open season at BPA\n"
            "3. Hedging plan for winter hydro variability given the latest NOAA precipitation "
            "outlook\n"
            "4. Counterparty credit review for our top 10 West Coast exposures\n"
            "5. Action items and ownership for each work stream coming out of the meeting\n\n"
            "I'd like to find a 2-hour block sometime next week. Please send Tracy your "
            "availability between Tuesday 9/18 and Friday 9/21. We will book the large conference "
            "room on 32 if we can get enough people in person, with a video bridge to Portland "
            "for the folks up there.\n\n"
            "Each desk lead should come prepared with:\n"
            "- Current position summary\n"
            "- Top three risks you are managing\n"
            "- Any open items requiring cross-desk coordination\n\n"
            "Also - we need to assign someone to own the follow-up task list and make sure action "
            "items get tracked to closure. I am thinking this should rotate quarterly. Volunteers "
            "welcome.\n\n"
            "Thanks,\n"
            "Tim"
        ),
    },
    {
        "id": "enron_00006",
        "from": "david.whitmore@calpine.com",
        "to": "louise.kitchen@enron.com",
        "cc": "",
        "subject": "COMPLETELY UNACCEPTABLE - Overbilling on August invoice, demand immediate explanation",
        "date": "Wed, 12 Sep 2001 11:23:55 -0700",
        "body": (
            "Louise,\n\n"
            "I am writing to express in the strongest possible terms my outrage at the August "
            "invoice your team sent us last Friday. The amount billed is $2,847,000 OVER what was "
            "agreed in our master netting agreement, and frankly the supporting documentation is "
            "so opaque that I cannot tell whether this is incompetence or something worse.\n\n"
            "Specifically:\n\n"
            "1. You billed us at peak hub pricing for 1,440 MWh that was clearly delivered "
            "during off-peak hours according to our own meter data. Either your settlement system "
            "is broken or someone is gaming the timestamps. Both possibilities are unacceptable.\n"
            "2. The 'congestion adjustment' line item of $890,000 has no methodology attached. "
            "When my settlements analyst called your group three times last week she was bounced "
            "between four different people and never got a straight answer.\n"
            "3. There is a $312,000 'capacity true-up' charge that does not appear anywhere in "
            "our agreement. I have personally re-read the contract twice and there is no such "
            "provision.\n\n"
            "This is not the first time we have had billing disputes with Enron this year, but it "
            "is by far the most egregious. My CFO is now asking me whether we should reconsider "
            "the entire relationship. We do over $400 million a year in business with you and "
            "this kind of treatment is going to push us to Williams or Duke if it does not stop.\n\n"
            "I want a complete, line-by-line written explanation of every disputed charge on my "
            "desk by end of business Friday. I want it signed by someone with actual authority - "
            "not another junior analyst. And I want a credit memo issued for any amounts that "
            "cannot be substantiated.\n\n"
            "If I do not have a satisfactory response by Friday I will be escalating directly to "
            "Greg Whalley and our legal team will begin preparing a formal dispute notice under "
            "Section 14.3 of the master agreement.\n\n"
            "I expect better.\n\n"
            "David Whitmore\n"
            "SVP, Commercial Operations\n"
            "Calpine Corporation"
        ),
    },
    {
        "id": "enron_00007",
        "from": "sherron.watkins@enron.com",
        "to": "andrew.fastow@enron.com",
        "cc": "richard.causey@enron.com",
        "subject": "Internal memo - Compliance concerns regarding Raptor entities require flagging",
        "date": "Thu, 20 Sep 2001 14:55:21 -0500",
        "body": (
            "Andy,\n\n"
            "I am writing this memo to formally raise serious compliance concerns I have "
            "identified during my recent review of the accounting treatment for the Raptor I, II, "
            "III, and IV special purpose entities. These concerns need to be flagged to the audit "
            "committee and addressed urgently before they create a much larger problem for the "
            "company.\n\n"
            "My specific concerns are as follows:\n\n"
            "1. The Raptor vehicles were capitalized in large part with Enron's own restricted "
            "stock and forward contracts on Enron stock. Under EITF 00-19 and recent guidance, "
            "this almost certainly fails the 3% independent equity at-risk test required for "
            "non-consolidation under FAS 140.\n"
            "2. The hedging transactions executed between Enron and the Raptors appear to lack "
            "economic substance because the Raptors have no ability to pay if Enron's stock "
            "declines. We are effectively hedging with ourselves.\n"
            "3. Mark-to-market gains of approximately $500 million that have been recognized from "
            "Raptor-related transactions in 2000 and 2001 appear to be at substantial risk of "
            "reversal if the structures fail to qualify for off-balance-sheet treatment.\n"
            "4. The disclosure language in our 10-K regarding related party transactions does "
            "not, in my view, adequately describe the economic relationship or the risks to "
            "shareholders.\n\n"
            "I believe we need to immediately:\n"
            "- Engage outside counsel (not Vinson & Elkins, given their involvement in the "
            "original structuring) to conduct an independent review\n"
            "- Brief the audit committee at the earliest opportunity\n"
            "- Begin scenario planning for a potential restatement of prior period results\n"
            "- Create a tracked task list with owners and deadlines for each remediation step\n\n"
            "I am genuinely worried about this. I have worked at this company for a long time and "
            "I believe in what we do, but I think we are an accounting scandal waiting to happen "
            "if we do not address these issues now. I would like to meet with you in person this "
            "week to discuss.\n\n"
            "Sherron Watkins\n"
            "Vice President, Corporate Development"
        ),
    },
    {
        "id": "enron_00008",
        "from": "marcus.henderson@elpaso.com",
        "to": "stanley.horton@enron.com",
        "cc": "",
        "subject": "Awaiting your response on the proposed Gulf Coast pipeline joint venture",
        "date": "Mon, 24 Sep 2001 13:18:09 -0500",
        "body": (
            "Stan,\n\n"
            "I wanted to follow up on the joint venture proposal we presented to your team three "
            "weeks ago regarding the Gulf Coast natural gas pipeline expansion project. We have "
            "not yet received a formal response and our board is asking for an update at next "
            "month's meeting, so I wanted to check in on the status of your internal review.\n\n"
            "As a reminder, the key terms we proposed are:\n\n"
            "1. 50/50 joint venture between El Paso Corporation and Enron Transportation Services "
            "to construct and operate approximately 380 miles of new 36-inch pipeline from the "
            "Henry Hub area to expanded delivery points in southeast Texas and Louisiana.\n"
            "2. Total project cost estimated at $740 million, with each party contributing $370 "
            "million in equity over a three-year construction period. Project financing for the "
            "remainder to be jointly arranged.\n"
            "3. Capacity rights split 50/50, with each partner having the right to market its "
            "share independently or through a joint marketing agreement to be negotiated "
            "separately.\n"
            "4. Operatorship by El Paso for the first ten years, with a reciprocal arrangement "
            "for the Sabine Pass extension Enron is proposing.\n"
            "5. Targeted in-service date of Q4 2004, subject to FERC certification timing.\n\n"
            "We believe this is a strong strategic fit for both companies. The Gulf Coast region "
            "is seeing significant industrial load growth and new LNG import capacity, and "
            "neither of us has the optimal pipeline footprint to capture that demand on our own. "
            "Together we can build something that neither company would justify building alone.\n\n"
            "Could you please share your thoughts on the proposal, even if your review is not yet "
            "complete? Specifically, I would appreciate hearing whether there are any deal terms "
            "that are non-starters from Enron's perspective so we can address those upfront, and "
            "whether the proposed timeline for definitive agreements (year-end 2001) is "
            "realistic from your side.\n\n"
            "Happy to set up a call if it would be easier than email. I look forward to your "
            "response.\n\n"
            "Best regards,\n"
            "Marcus Henderson\n"
            "EVP, Corporate Development\n"
            "El Paso Corporation"
        ),
    },
    {
        "id": "enron_00009",
        "from": "newsletter@platts.com",
        "to": "subscribers@platts.com",
        "cc": "",
        "subject": "Platts Energy Weekly - Industry Update, Issue 38 of 2001",
        "date": "Fri, 28 Sep 2001 08:00:00 -0400",
        "body": (
            "Welcome to the latest edition of Platts Energy Weekly, your source for "
            "comprehensive analysis and commentary on global energy markets. This is your "
            "subscriber newsletter and no action is required on your part.\n\n"
            "IN THIS ISSUE:\n\n"
            "FEATURED ARTICLE: The Changing Landscape of Western U.S. Natural Gas Storage\n"
            "Our lead analyst examines the impact of recent storage facility expansions in "
            "the Rocky Mountain region on regional basis differentials and seasonal price "
            "spreads. Total working gas capacity in the West has increased by approximately "
            "180 Bcf over the past 18 months, with significant implications for traders "
            "managing winter exposure.\n\n"
            "MARKETS IN REVIEW:\n"
            "- Henry Hub spot prices averaged $2.18/MMBtu this week, down 6% week-over-week\n"
            "- Crude oil prices remained range-bound between $26 and $28 per barrel\n"
            "- Coal prices at major basins were largely unchanged\n"
            "- Power prices in the Midwest moderated as cooler weather reduced load\n\n"
            "REGULATORY ROUNDUP:\n"
            "- FERC issued three new RTO-related orders this week\n"
            "- EPA announced an extension of the comment period on new source review reforms\n"
            "- The California PUC opened a new docket on long-term resource adequacy\n\n"
            "UPCOMING EVENTS:\n"
            "- Platts Global Energy Outlook Conference, Houston, October 15-17\n"
            "- LDC Forum Northeast, Boston, October 22-24\n"
            "- IPAA Annual Meeting, Las Vegas, November 5-8\n\n"
            "READER POLL RESULTS:\n"
            "Last week we asked subscribers whether they expected NYMEX natural gas futures to "
            "trade above or below $3.00/MMBtu by year-end. 62% predicted above, 38% predicted "
            "below. Thanks to the 1,247 readers who participated.\n\n"
            "To unsubscribe or update your delivery preferences, visit our subscriber portal. "
            "Comments and story tips can be sent to editor@platts.com. Platts Energy Weekly is "
            "distributed every Friday morning.\n\n"
            "Copyright Platts, a division of The McGraw-Hill Companies."
        ),
    },
    {
        "id": "enron_00010",
        "from": "mark.haedicke@enron.com",
        "to": "kenneth.lay@enron.com",
        "cc": "jeff.skilling@enron.com, james.derrick@enron.com",
        "subject": "URGENT LEGAL - Immediate escalation required: Southern California Edison contract dispute filing imminent",
        "date": "Tue, 02 Oct 2001 17:42:11 -0500",
        "body": (
            "Ken,\n\n"
            "I am writing to escalate an extremely urgent legal matter that requires your "
            "immediate attention and a decision by you tonight or first thing tomorrow morning at "
            "the latest. Our outside counsel at Vinson & Elkins has just informed me that "
            "Southern California Edison's legal team is preparing to file a complaint in federal "
            "district court in Los Angeles tomorrow afternoon seeking to void approximately "
            "$1.2 billion in forward power supply contracts on the grounds of duress and "
            "unconscionability arising out of the 2000-2001 California energy crisis.\n\n"
            "The summary of the situation:\n\n"
            "1. SCE alleges that the long-dated bilateral contracts they entered into with Enron "
            "Power Marketing during the period of March through June 2001 were the product of "
            "duress because they had no commercial alternative to contracting at the prices we "
            "offered given the supply emergency at the time.\n"
            "2. They are seeking rescission of the contracts, restitution of approximately "
            "$340 million in payments already made, and punitive damages of up to $500 million.\n"
            "3. Their complaint reportedly cites specific internal Enron trading communications "
            "they obtained through the FERC investigation discovery process, including emails "
            "discussing the 'Death Star' and 'Get Shorty' strategies. This is extremely "
            "problematic from a public relations standpoint regardless of the legal merits.\n"
            "4. If they file tomorrow as planned, the story will lead the front page of the "
            "Wall Street Journal on Thursday morning. Our investor relations team has already "
            "received inquiries from two reporters who appear to have been tipped off.\n\n"
            "We have a narrow window - probably less than 18 hours - to attempt to negotiate a "
            "standstill agreement that would defer the filing in exchange for entering into "
            "good-faith settlement discussions. Vinson & Elkins believes a deal might be "
            "possible but only if we authorize a meaningful opening offer (their suggestion is "
            "$150-200 million in contract restructuring).\n\n"
            "This needs to escalate to you immediately. I need a decision by 7:00 AM tomorrow on "
            "whether to authorize the standstill approach or prepare to litigate. I am available "
            "on my cell phone all night. The board's litigation committee should probably be "
            "convened on an emergency basis as well.\n\n"
            "Please flag this as the highest priority. The next 24 hours could be material to "
            "the company.\n\n"
            "Mark Haedicke\n"
            "General Counsel, Enron Wholesale Services"
        ),
    },
]

def write_csv():
    fields = ["id", "from", "to", "cc", "subject", "date", "body"]
    with open(OUTPUT_CSV, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(EMAILS)

if __name__ == "__main__":
    write_csv()
    print("Done — 10 emails written to sample_emails.csv")

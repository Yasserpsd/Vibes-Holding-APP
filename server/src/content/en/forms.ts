import type { Translation } from '../i18n.js';
import type { FormsContent } from '../../forms/content.js';

/** The registration forms in English. Field keys, links and the shape of every form are the Arabic block's. */
export const FORMS_EN: Translation<FormsContent> = {
  forms: [
    {
      key: 'success-partners',
      title: 'Success Partners registration',
      intro:
        'Register your venture in the Success Partners programme: a specialised committee reviews your registration, and the venture is presented to investors in the Projects Bank only once approved. Subscribed members get priority in applying and in presentation.',
      closedText: "Registration in the programme is currently paused. Follow the club's announcements or write to the management.",
      submitLabel: 'Send the request',
      successText:
        'We received your Success Partners registration; the programme committee will review it and the management will contact you.',
      memberNudge:
        'Note: your venture will not be published in the Projects Bank and will not be presented to any potential partners until you subscribe to the annual membership. Activate your membership now so your venture enters the circle shown to the club’s investors.',
      nonMemberNotice:
        'It looks like you do not hold an active annual membership: your registration will be reviewed at no charge, but your venture will not be published or presented to potential partners in the Projects Bank until the annual membership is activated.',
      scopeNotice:
        'We work only with ventures inside the Kingdom of Saudi Arabia.\nYou may apply from any country, provided your venture operates in the Kingdom or you aim to establish it there.\nWe do not work with ventures outside the Kingdom.',
      abroadNotice:
        'Your mobile number is from outside the Kingdom, and your request is welcome.\nA reminder: we work only with ventures inside the Kingdom of Saudi Arabia, or ones whose owners intend to establish them there.',
      pathsTitle: 'Entrepreneurial Project Evaluation and Presentation',
      pathsNotice:
        'Notice: Projects submitted through the Investors Club® app are reviewed and evaluated against the approved criteria. Each project’s presentation pathway is determined by its evaluation results and whether it meets these criteria, as follows:',
      fields: [
        { key: 'firstName', label: 'First name' },
        { key: 'lastName', label: 'Last name' },
        { key: 'country', label: 'Country', placeholder: 'For example: Saudi Arabia' },
        { key: 'city', label: 'City' },
        { key: 'whatsapp', label: 'WhatsApp number' },
        { key: 'email', label: 'E-mail' },
        { key: 'company', label: 'Company name' },
        {
          key: 'stage',
          label: 'Which stage describes your venture?',
          options: ['I have an early product', 'Started generating revenue', 'In the expansion stage', 'Other'],
        },
        {
          key: 'sector',
          label: 'Sector',
          options: [
            'Technology and software',
            'Health and biotechnology',
            'Education and training',
            'Energy and sustainability',
            'Financial services and FinTech',
            'Commerce and retail',
            'Consulting and management development',
            'Tourism and hospitality',
            'Logistics and transport',
            'Entertainment and media',
            'Industry and advanced manufacturing',
            'Real estate and urban development',
            'Cybersecurity and data solutions',
            'Food and beverages',
            'Other',
          ],
        },
        { key: 'summary', label: 'A brief description of the company, the idea or the proposed partnership' },
        { key: 'deckFile', label: 'Pitch deck or feasibility summary: PDF, PowerPoint, Word or an image' },
        { key: 'crFile', label: 'Commercial registration: PDF or an image' },
        { key: 'articlesFile', label: 'Articles of association: PDF or an image' },
        { key: 'website', label: "Your company's or venture's website", placeholder: 'The link, or write “None”' },
        { key: 'wantWebsite', label: 'I would like an introductory website built for my venture within the programme, and I understand that the offered percentage will be negotiated and will go above 10% (optional).' },
        { key: 'hasApp', label: 'Does your venture have an app?', options: ['Yes', 'No'] },
        { key: 'androidLink', label: 'Your app on Google Play', placeholder: 'The link, or write “None”' },
        { key: 'iosLink', label: 'Your app on the App Store', placeholder: 'The link, or write “None”' },
        {
          key: 'wantApp',
          label:
            'I would like an app designed for my venture and published in full on Google Play and the App Store at no charge within the programme, and I understand that the offered percentage will be negotiated and will go above 10% (optional).',
        },
        {
          key: 'ownership',
          label:
            'I accept that Vibes Ventures receives a 10% official ownership stake in my business if any partnership with club members is completed, under the terms of the Success Partners programme agreement.',
        },
        { key: 'nda', label: 'I have read the non-disclosure agreement (NDA) and all of its clauses, and I agree to and abide by all of its terms and conditions.' },
        {
          key: 'pathEvents',
          label:
            'Path One: Evaluation and Presentation at Club Events\nPV shall assess the project through an independent evaluation committee. If the project receives a score of 8–10 out of 10, Investors Club® shall adopt the project and present it at its regular private gatherings and evening events.',
        },
        {
          key: 'pathBank',
          label:
            'Path Two: Listing in the Projects Bank\nIf the project is not accepted or does not meet the approved criteria, it shall be listed in the Projects Bank, where it will remain available for review by all interested Neutrals and Investors for one full year.',
        },
      ],
    },
    {
      key: 'workshop',
      title: 'Workshop registration',
      intro:
        'The “Your venture from idea to execution” workshop: three practical days, 17 to 19 October 2026, at the club venue in Riyadh and online. After registering, the management contacts you to settle the fee and confirm your seat.',
      closedText: "Registration for the current workshop is closed. Follow the club's announcements for the next one.",
      submitLabel: 'Register',
      successText: 'We received your workshop registration; the management will contact you to confirm your seat and settle the fee.',
      fields: [
        { key: 'city', label: 'City' },
        { key: 'mode', label: 'How you will attend', options: ['In person at the club venue in Riyadh', 'Online'] },
        { key: 'bio', label: 'A short note about you and your business' },
        { key: 'terms', label: "I agree to the workshop's terms and conditions." },
      ],
    },
    {
      key: 'app-publish',
      title: 'Publish your app on Android and iOS',
      intro:
        'With your annual membership the club publishes your app on Google Play and the App Store at no charge. Fill in your app details and the management will contact you to collect the files and complete the publishing.',
      closedText: "Publishing requests are paused for now. Follow the club's announcements or message the management.",
      submitLabel: 'Send the publishing request',
      successText: 'We received your publishing request; the management will contact you to collect the files and store accounts and complete the publishing.',
      fields: [
        { key: 'appName', label: 'App name' },
        { key: 'summary', label: 'A brief description of the app and what it offers' },
        { key: 'platforms', label: 'Requested platforms', options: ['Android and iOS together', 'Android only', 'iOS only'] },
        { key: 'status', label: 'App status', options: ['Ready to publish', 'In development', 'An idea that needs building first'] },
        { key: 'link', label: 'A demo link or the app website (optional)' },
        { key: 'whatsapp', label: 'WhatsApp number for contact' },
        { key: 'ownership', label: 'I confirm that I own the app or am officially authorised to publish it.' },
      ],
    },
    {
      key: 'meetup-five-minutes',
      title: 'Register for the “5 Minutes” meetup',
      intro: 'Register to attend or present your venture at the “5 Minutes” meetup; the management will contact you to confirm the details and the next date.',
      closedText: "Registration for this meetup is currently closed. Follow the club's announcements for the next one.",
      submitLabel: 'Register now',
      successText: 'We received your “5 Minutes” registration; the management will contact you to confirm the details and the date.',
      fields: [
        { key: 'role', label: 'How you take part', options: ['Presenting my venture as an entrepreneur', 'Attending as an investor', 'Attending to experience it'] },
        { key: 'project', label: 'Your venture name in the Projects Bank (for presenters)' },
        { key: 'mode', label: 'How you will attend', options: ['In person at the club venue in Riyadh', 'Online'] },
        { key: 'whatsapp', label: 'WhatsApp number for contact' },
        { key: 'notes', label: 'Extra notes (optional)' },
      ],
    },
    {
      key: 'meetup-private-pitch',
      title: 'Register for the “Private Pitch” meetup',
      intro: 'Register your attendance at the “Private Pitch” meetup (S-Event); the management will send you the next edition’s details and date.',
      closedText: "Registration for this meetup is currently closed. Follow the club's announcements for the next pitch.",
      submitLabel: 'Register your attendance',
      successText: 'We received your “Private Pitch” registration; the management will contact you with the next edition’s details.',
      fields: [
        { key: 'mode', label: 'How you will attend', options: ['In person at the club venue in Riyadh', 'Online'] },
        { key: 'whatsapp', label: 'WhatsApp number for contact' },
        { key: 'bio', label: 'A short note about you and your interest' },
      ],
    },
    {
      key: 'meetup-elite-challenge',
      title: 'Register for the “Elite Challenge” meetup',
      intro: 'Join the “Elite Challenge” meetup: investors competing for distinctive partnerships with approved ventures from the Projects Bank.',
      closedText: "Registration for this meetup is currently closed. Follow the club's announcements for the next one.",
      submitLabel: 'Join now',
      successText: 'We received your “Elite Challenge” registration; the management will contact you to confirm the details and the date.',
      fields: [
        { key: 'side', label: 'How you take part', options: ['Joining as an investor', 'Nominating my venture to present'] },
        { key: 'project', label: 'Your venture name in the Projects Bank (for nominees)' },
        { key: 'mode', label: 'How you will attend', options: ['In person at the club venue in Riyadh', 'Online'] },
        { key: 'whatsapp', label: 'WhatsApp number for contact' },
        { key: 'bio', label: 'A short note about you' },
      ],
    },
    {
      key: 'meetup-open-day',
      title: 'Register for the “Open Day” meetup',
      intro: 'Join the “Open Day”: an open space for members to meet, network and exchange experiences with no set agenda.',
      closedText: "Registration for this meetup is currently closed. Follow the club's announcements for the next Open Day.",
      submitLabel: 'Join now',
      successText: 'We received your “Open Day” registration; the management will contact you with the date and details.',
      fields: [
        { key: 'mode', label: 'How you will attend', options: ['In person at the club venue in Riyadh', 'Online'] },
        { key: 'whatsapp', label: 'WhatsApp number for contact' },
        { key: 'topic', label: 'A topic or experience you would like to talk about (optional)' },
      ],
    },
    {
      key: 'meetup-your-own',
      title: 'Create your own meetup',
      intro: 'Tell us about your meetup: we invite the interested audience and run it professionally at the club venue and online, and the management will contact you with the arrangements.',
      closedText: "Private meetup requests are paused for now. Message the management or follow the club's announcements.",
      submitLabel: 'Create your meetup now',
      successText: 'We received your meetup request; the management will contact you about the arrangements and the date.',
      fields: [
        { key: 'goal', label: 'The goal of your meetup', options: ['Pitching my own venture', 'Running a workshop', 'Launching a new product', 'Attracting people to my idea', 'Looking for partners', 'Other'] },
        { key: 'idea', label: 'Tell us about your meetup idea' },
        { key: 'audience', label: 'The audience you want to reach' },
        { key: 'whatsapp', label: 'WhatsApp number for contact' },
      ],
    },
    {
      key: 'founder-meeting',
      title: 'Meet the founder',
      intro:
        'Relationships begin with a meeting.\nA friendly, direct meeting with Eng. Salem Al-Masrahi, founder of Vibes Ventures, in person at the Investors Club venue in Riyadh or online. We get to know your ambition and look at how we can build value together.',
      closedText: "Requests to meet the founder are paused for now. Follow the club's announcements or message the management.",
      submitLabel: 'Request the meeting',
      successText: 'We received your request. The club team will contact you on WhatsApp to set the meeting time.',
      fields: [{ key: 'method', label: 'How to meet', options: ['In person at the club venue in Riyadh', 'Online'] }],
    },
  ],
};

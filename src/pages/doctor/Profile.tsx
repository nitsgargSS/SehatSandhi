import { useEffect, useState } from 'react'
import { track } from '../../lib/analytics'
import { useParams, Link } from 'react-router-dom'
import { MapPin, Clock, CheckCircle2, ArrowLeft, Share2, Copy, Star, Globe2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { Practitioner, SPECIALITIES, WA_LINK } from '../../types'
import { useLanguage } from '../../i18n/LanguageContext'
import SiteHeader, { HeaderLink, HeaderCta, shopIcon, PageShell } from '../../components/SiteHeader'
import SiteFooter from '../../components/SiteFooter'
import { Spinner } from '../../components/Loading'
import { listSubSpecialities, subNames, type SubSpeciality } from '../../lib/specialitiesApi'
import { jsonLd } from '../../lib/safeWeb'

/** A place this doctor practises, and what they charge there. */
interface Post {
  business_id: string
  business_name: string
  vertical: string
  address: string | null
  pin_codes: string[]
  consultation_fee: number
  is_primary: boolean
  /** 0221: what else they practise, and the problems they treat. */
  other_specialities?: string[] | null
  sub_specialities?: string[] | null
  /** 0136 */
  discounted_fee?: number | null
  reg_verified?: boolean
}

interface RatingAgg {
  avg_rating: number
  total_reviews: number
  is_top_rated: boolean
}

interface Review {
  id: string
  overall_rating: number
  waiting_time: string | null
  communication: string | null
  value_for_money: string | null
  review_text: string | null
  created_at: string
}

const subRatingLabel = (t: (k: string) => string, v: string | null) => {
  if (!v) return null
  if (v === 'good') return t('profilePage.ratingGood')
  if (v === 'ok') return t('profilePage.ratingOk')
  return t('profilePage.ratingBad')
}

export default function DoctorProfile() {
  const { slug } = useParams()
  const { t, lang } = useLanguage()
  const [doctor, setDoctor] = useState<Practitioner | null>(null)
  const [subList, setSubList] = useState<SubSpeciality[]>([])
  useEffect(() => { listSubSpecialities().then(setSubList) }, [])
  // Where this doctor works. Each post carries the fee AT that business,
  // because the same doctor legitimately charges differently in different
  // places — which a single consultation_fee on one row could never say.
  const [posts, setPosts] = useState<Post[]>([])
  // 0324: which of these places are listed on Sehatsandhi International.
  const [intlListed, setIntlListed] = useState<string[]>([])
  const [ratingAgg, setRatingAgg] = useState<RatingAgg | null>(null)
  const [reviews, setReviews] = useState<Review[]>([])
  const [loading, setLoading] = useState(true)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const load = async () => {
      if (!slug) { setLoading(false); return }

      // Resolve by the id fragment the URL carries, not by the name.
      //
      // This used to derive a name from the slug and .ilike('%name%').single().
      // Three ways that failed: a two-word slug produced an empty search that
      // matched every active listing; an unanchored substring matched any name
      // containing another ("Sharma" inside "Sharmarani"); and .single() throws
      // on more than one row, so two similarly-named clinics meant NEITHER
      // profile loaded — both patients got "Doctor not found", and the error was
      // discarded so nobody found out. The page invites patients to share and
      // print these links, so a URL that rots when an unrelated clinic signs up
      // is not a small thing.
      //
      // doctorUrl() ends the slug with the first 8 characters of the id. Match
      // on that: exact, and two listings cannot collide.
      const idFragment = slug.split('-').pop() ?? ''
      const looksLikeId = /^[0-9a-f]{8}$/.test(idFragment)

      // `id` is a uuid column, and Postgres has no ilike for uuid
      // ("operator does not exist: uuid ~~*"), so the prefix match is expressed
      // as a range over the text form instead: everything from the fragment up
      // to the next value. Uses the primary key index rather than a scan.
      // Public columns only (0137): anonymous readers are no longer allowed the
      // doctor's phone, email or login id, and '*' would ask for them.
      let query = supabase.from('practitioners')
        .select('id, full_name, speciality, qualification, reg_number, photo_url, status, about, experience_years, languages, imr_status, created_at')
        .eq('status', 'active')
      query = looksLikeId
        ? query.gte('id', `${idFragment}-0000-0000-0000-000000000000`)
               .lte('id', `${idFragment}-ffff-ffff-ffff-ffffffffffff`)
        // Links shared before ids were in the slug. Best effort on the name,
        // and limit(1) rather than .single() so a near-miss shows SOMETHING
        // rather than 404ing both listings.
        : query.ilike('full_name', `%${slug.replace(/-/g, ' ')}%`)

      const { data: rows, error } = await query.limit(1)
      if (error) console.warn('[profile] lookup failed:', error.message)
      const data = rows?.[0] ?? null

      setDoctor(data as unknown as Practitioner | null)
      // A profile open is the signal a business cares most about, and the
      // denominator for "seen 240 times, opened 12".
      if (data?.id) track('doctor_view', { practitionerId: data.id, speciality: data.speciality })

      // Everywhere this doctor works, primary first. This used to be the
      // branches of one listing; it is now the businesses they are attached to,
      // which is the same question asked correctly — a visiting consultant's
      // other hospital was simply invisible before.
      if (data?.id) {
        const { data: posts } = await supabase
          .from('public_practitioner_businesses')
          .select('*').eq('practitioner_id', data.id)
          .order('is_primary', { ascending: false })
        setPosts((posts ?? []) as Post[])

        // Reviews follow the places they work: a patient rates where they were
        // seen. Aggregated across all of them for this doctor's own page.
        const businessIds = (posts ?? []).map(b => b.business_id)
        if (businessIds.length) {
          supabase.rpc('sehat_intl_listed', { p_ids: businessIds }).then(({ data: ids }) => setIntlListed((ids as string[] | null) ?? []))
          const { data: reviewRows } = await supabase
            .from('ratings')
            .select('id, overall_rating, waiting_time, communication, value_for_money, review_text, created_at')
            .in('business_id', businessIds).eq('is_visible', true)
            .order('created_at', { ascending: false }).limit(10)
          setReviews(reviewRows || [])
        }
      }

      setLoading(false)
    }
    load()
  }, [slug])

  const copyLink = () => {
    navigator.clipboard.writeText(window.location.href)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <Spinner size={28} label={t('profilePage.loading')} />
        <span className="text-gray-400 text-sm">{t('profilePage.loading')}</span>
      </div>
    </div>
  )

  if (!doctor) return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="text-center">
        <div className="text-6xl mb-4">🏥</div>
        <h2 className="text-xl font-bold text-navy-700 mb-2">{t('profilePage.notFoundTitle')}</h2>
        <p className="text-gray-500 text-sm mb-6">{t('profilePage.notFoundDesc')}</p>
        <Link to="/browse" className="btn-teal">{t('profilePage.findAnother')}</Link>
      </div>
    </div>
  )

  const speciality = SPECIALITIES.find(s => s.id === doctor.speciality)
  const alsoPractises = (posts[0]?.other_specialities ?? [])
    .map(id => SPECIALITIES.find(s => s.id === id)).filter(Boolean).map(s => (lang === 'hi' ? s!.hi : s!.en))
  const treats = subNames(subList, posts[0]?.sub_specialities, lang === 'hi' ? 'hi' : 'en')

  // Schema.org structured data — includes aggregateRating when
  // real reviews exist, enabling star ratings in Google search
  const schema: any = {
    '@context': 'https://schema.org',
    '@type': 'Physician',
    name: doctor.full_name,
    medicalSpecialty: speciality?.en || doctor.speciality,
    address: {
      '@type': 'PostalAddress',
      streetAddress: posts[0]?.address ?? '',
      addressRegion: 'Haryana',
      addressCountry: 'IN',
    },
  }
  if (ratingAgg && ratingAgg.total_reviews > 0) {
    schema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: ratingAgg.avg_rating,
      reviewCount: ratingAgg.total_reviews,
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(schema) }} />

      {/* A patient usually lands here straight from a WhatsApp link, so this is
          the page that has to look like us. */}
      <SiteHeader>
        <HeaderLink to="/">{t('profilePage.backToHome')}</HeaderLink>
        <HeaderCta to="/business" icon={shopIcon}>List your business</HeaderCta>
      </SiteHeader>

      <PageShell style={{ paddingTop: 32, paddingBottom: 32 }}>
        <div className="max-w-3xl mx-auto space-y-4">

        {/* Main profile card */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="h-24 bg-gradient-to-r from-teal-600 to-navy-700" />

          <div className="px-6 pb-6">
            {/* Avatar */}
            <div className="flex items-end justify-between -mt-12 mb-4">
              {doctor.photo_url ? (
                <img src={doctor.photo_url} alt={doctor.full_name}
                  className="w-24 h-24 rounded-2xl border-4 border-white shadow-md object-cover bg-white" />
              ) : (
                <div className="w-24 h-24 rounded-2xl bg-white border-4 border-white shadow-md flex items-center justify-center text-3xl font-bold text-teal-600 bg-teal-50">
                  {doctor.full_name.split(' ').pop()?.charAt(0)}
                </div>
              )}
              <div className="flex gap-2 mt-12">
                <button onClick={copyLink}
                  className="flex items-center gap-1.5 text-xs border border-gray-200 px-3 py-1.5 rounded-lg hover:border-teal-400 text-gray-500 hover:text-teal-600 transition">
                  {copied ? <><CheckCircle2 className="w-3.5 h-3.5 text-teal-500" /> {t('profilePage.copied')}</> : <><Copy className="w-3.5 h-3.5" /> {t('profilePage.copyLink')}</>}
                </button>
                <button onClick={() => navigator.share?.({ title: doctor.full_name, url: window.location.href })}
                  className="flex items-center gap-1.5 text-xs border border-gray-200 px-3 py-1.5 rounded-lg hover:border-teal-400 text-gray-500 hover:text-teal-600 transition">
                  <Share2 className="w-3.5 h-3.5" /> {t('profilePage.share')}
                </button>
              </div>
            </div>

            {/* Name + badges */}
            <div className="flex items-start justify-between flex-wrap gap-2 mb-1">
              <div>
                <h1 className="text-2xl font-bold text-navy-700">{doctor.full_name}</h1>
                <p className="text-gray-500 text-sm">
                  {doctor.qualification}
                  {posts.some(x => x.reg_verified) && (
                    <span className="text-teal-600 ml-2" title="Registration number checked">✓ Registered doctor</span>
                  )}
                </p>
                {(doctor.experience_years || doctor.languages?.length) ? (
                  <p className="text-gray-500 text-sm mt-0.5">
                    {[doctor.experience_years ? `${doctor.experience_years} years' experience` : null,
                      doctor.languages?.length ? `Speaks ${doctor.languages.join(', ')}` : null].filter(Boolean).join(' · ')}
                  </p>
                ) : null}
                {doctor.about && (
                  <p className="text-sm text-gray-700 mt-3 whitespace-pre-line leading-relaxed">{doctor.about}</p>
                )}
              </div>
              <div className="flex flex-col items-end gap-1.5">
                {/* Only when the registration was actually checked (0136) —
                    it used to show on every doctor. */}
                {['matched', 'confirmed'].includes((doctor as Practitioner & { imr_status?: string }).imr_status ?? '') && (
                  <span className="flex items-center gap-1.5 bg-teal-50 text-teal-700 border border-teal-200 px-3 py-1.5 rounded-full text-xs font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" /> {t('profilePage.verifiedBadge')}
                  </span>
                )}
                {/* Top Rated — auto-computed, never influenced by payment.
                    Deliberately a separate, differently-styled badge from
                    Verified, so patients can tell the two apart. */}
                {ratingAgg?.is_top_rated && (
                  <span className="flex items-center gap-1.5 bg-amber-50 text-amber-700 border border-amber-200 px-3 py-1.5 rounded-full text-xs font-medium">
                    {t('profilePage.topRatedBadge')}
                  </span>
                )}
              </div>
            </div>

            {/* Rating summary */}
            <div className="mb-3">
              {ratingAgg && ratingAgg.total_reviews > 0 ? (
                <div className="flex items-center gap-1.5">
                  <div className="flex">
                    {[1, 2, 3, 4, 5].map(i => (
                      <Star key={i} className={`w-4 h-4 ${i <= Math.round(ratingAgg.avg_rating) ? 'fill-amber-400 text-amber-400' : 'text-gray-200'}`} />
                    ))}
                  </div>
                  <span className="text-sm font-semibold text-navy-700">{ratingAgg.avg_rating}</span>
                  <span className="text-xs text-gray-400">({ratingAgg.total_reviews})</span>
                </div>
              ) : (
                <p className="text-xs text-gray-400">{t('profilePage.noRatingsYet')}</p>
              )}
            </div>

            {/* Speciality */}
            <p className="text-teal-600 font-semibold mb-4">
              {speciality ? (lang === 'hi' ? `${speciality.hi} — ${speciality.en}` : `${speciality.en} — ${speciality.hi}`) : doctor.speciality}
            </p>
            {/* 0221: "also practises" and "treats" — said by the doctor, shown as such. */}
            {(alsoPractises.length > 0 || treats.length > 0) && (
              <div className="text-sm text-gray-600 -mt-2 mb-4 space-y-1">
                {alsoPractises.length > 0 && <p><span className="text-gray-400">Also practises:</span> {alsoPractises.join(' · ')}</p>}
                {treats.length > 0 && <p><span className="text-gray-400">Treats:</span> {treats.join(' · ')}</p>}
              </div>
            )}

            {/* Info grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
              <div className="flex items-start gap-3 bg-gray-50 rounded-xl p-3">
                <MapPin className="w-4 h-4 text-teal-500 mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs text-gray-400 mb-0.5">
                    {posts.length > 1 ? 'Where they practise' : t('profilePage.labelClinicAddress')}
                  </p>
                  {posts.length > 0 ? (
                    posts.map((b, i) => (
                      <div key={b.business_id} className={i > 0 ? 'mt-2 pt-2 border-t border-gray-200' : ''}>
                        <p className="text-sm text-gray-700">
                          {b.business_name}
                          {b.is_primary && posts.length > 1 && (
                            <span className="text-[10px] bg-teal-50 text-teal-700 border border-teal-200 px-1.5 py-0.5 rounded-full ml-1.5">
                              main
                            </span>
                          )}
                        </p>
                        {b.address && <p className="text-xs text-gray-500">{b.address}</p>}
                        {intlListed.includes(b.business_id) && (
                          <Link to={`/international/hospitals/${b.business_id}`} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-teal-700 hover:underline">
                            <Globe2 className="w-3.5 h-3.5" /> Treats patients from abroad — see on Sehatsandhi International
                          </Link>
                        )}
                        {b.consultation_fee > 0 && (
                          <p className="text-xs text-gray-500">
                            {b.discounted_fee != null && b.discounted_fee < b.consultation_fee
                              ? <><s className="text-gray-400">₹{b.consultation_fee}</s> <b className="text-teal-700">₹{b.discounted_fee}</b> consultation</>
                              : <>₹{b.consultation_fee} consultation</>}
                          </p>
                        )}
                      </div>
                    ))
                  ) : (
                    <p className="text-sm text-gray-500">Not currently listed at a clinic.</p>
                  )}
                </div>
              </div>
              <div className="flex items-start gap-3 bg-gray-50 rounded-xl p-3">
                <span className="text-lg mt-0.5">📍</span>
                <div>
                  <p className="text-xs text-gray-400 mb-0.5">{t('profilePage.labelCoverageArea')}</p>
                  <p className="text-sm text-gray-700">
                    {[...new Set(posts.flatMap(b => b.pin_codes ?? []))].join(', ')}
                  </p>
                </div>
              </div>
            </div>

            {/* Book button */}
            <a href={WA_LINK}
               target="_blank" rel="noreferrer"
               onClick={() => track('whatsapp_click', { practitionerId: doctor.id, businessId: posts[0]?.business_id ?? null, speciality: doctor.speciality })}
               className="btn-teal w-full justify-center py-4 text-base shadow-lg shadow-teal-100">
              {t('profilePage.bookButton')}
            </a>
            <p className="text-center text-xs text-gray-400 mt-2">{t('profilePage.bookSubtext')}</p>
          </div>
        </div>

        {/* Patient Reviews — only shown when reviews actually exist */}
        {reviews.length > 0 && (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
            <h3 className="font-bold text-navy-700 mb-4">
              {t('profilePage.reviewsTitle')} ({ratingAgg?.total_reviews || reviews.length})
            </h3>
            <div className="space-y-4">
              {reviews.map(r => (
                <div key={r.id} className="border-b border-gray-50 last:border-0 pb-4 last:pb-0">
                  <div className="flex items-center gap-2 mb-1.5">
                    <div className="flex">
                      {[1, 2, 3, 4, 5].map(i => (
                        <Star key={i} className={`w-3.5 h-3.5 ${i <= r.overall_rating ? 'fill-amber-400 text-amber-400' : 'text-gray-200'}`} />
                      ))}
                    </div>
                    <span className="text-xs text-gray-400">
                      {new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </span>
                  </div>
                  {r.review_text && <p className="text-sm text-gray-700 mb-2">{r.review_text}</p>}
                  <div className="flex flex-wrap gap-1.5">
                    {r.waiting_time && (
                      <span className="text-[11px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                        {t('profilePage.waitingTimeLabel')}: {subRatingLabel(t, r.waiting_time)}
                      </span>
                    )}
                    {r.communication && (
                      <span className="text-[11px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                        {t('profilePage.communicationLabel')}: {subRatingLabel(t, r.communication)}
                      </span>
                    )}
                    {r.value_for_money && (
                      <span className="text-[11px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                        {t('profilePage.valueLabel')}: {subRatingLabel(t, r.value_for_money)}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* How to book */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
          <h3 className="font-bold text-navy-700 mb-4">{t('profilePage.howToBookTitle')}</h3>
          <div className="space-y-3">
            {[
              ['1', t('profilePage.howStep1Title'), t('profilePage.howStep1Desc')],
              ['2', t('profilePage.howStep2Title'), t('profilePage.howStep2Desc')],
              ['3', t('profilePage.howStep3Title'), t('profilePage.howStep3Desc')],
              ['4', t('profilePage.howStep4Title'), t('profilePage.howStep4Desc')],
            ].map(([n, ti, d]) => (
              <div key={n} className="flex items-start gap-3">
                <div className="w-7 h-7 rounded-full bg-teal-100 text-teal-700 flex items-center justify-center text-xs font-bold shrink-0">{n}</div>
                <div>
                  <p className="text-sm font-medium text-gray-800">{ti}</p>
                  <p className="text-xs text-gray-400">{d}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Share card */}
        <div className="bg-navy-700 rounded-2xl p-6 text-white">
          <h3 className="font-bold mb-2">{t('profilePage.shareCardTitle')}</h3>
          <p className="text-white/60 text-sm mb-4">{t('profilePage.shareCardDesc')}</p>
          <button onClick={copyLink}
            className="bg-white text-navy-700 font-semibold px-6 py-2.5 rounded-full text-sm hover:bg-gray-50 transition">
            {copied ? `✓ ${t('profilePage.copied')}` : t('profilePage.shareCardButton')}
          </button>
        </div>

        {/* Find more */}
        <div className="text-center py-4">
          <p className="text-gray-500 text-sm mb-3">{t('profilePage.findMoreText')}</p>
          <Link to="/browse" className="btn-navy text-sm">{t('profilePage.findMoreLink')}</Link>
        </div>

      </div>
      </PageShell>

      <SiteFooter />
    </div>
  )
}

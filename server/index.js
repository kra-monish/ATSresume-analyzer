import express from 'express'
import cors from 'cors'
import multer from 'multer'
import mammoth from 'mammoth'
import pdf from 'pdf-parse'
import JSZip from 'jszip'

const app = express()
app.use(cors())
app.use(express.json({ limit: '1mb' }))

const supportedExtensions = new Set(['.txt', '.pdf', '.docx', '.rtf', '.pptx'])
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, done) => {
    const extension = file.originalname.slice(file.originalname.lastIndexOf('.')).toLowerCase()
    done(null, supportedExtensions.has(extension))
  }
})

const activityEvents = new Set(['app_opened', 'analysis_completed', 'interview_questions_generated'])
const recentActivity = []

async function recordActivity(event) {
  const activity = { event, at: new Date().toISOString() }
  recentActivity.unshift(activity)
  recentActivity.splice(50)
  console.info(`[activity] ${event} at ${activity.at}`)

  if (!process.env.DEVELOPER_WEBHOOK_URL) return
  try {
    await fetch(process.env.DEVELOPER_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: 'ResumeReady', ...activity })
    })
  } catch (error) {
    console.warn('[activity] Developer webhook could not be reached:', error.message)
  }
}

const skillBank = [
  'javascript','typescript','python','java','c++','react','angular','vue','node.js','express','next.js',
  'html','css','tailwind','bootstrap','sql','mongodb','postgresql','mysql','firebase','aws','docker','git',
  'rest api','graphql','redux','figma','power bi','excel','machine learning','data analysis','pandas','numpy',
  'tensorflow','java spring','spring boot','kubernetes','linux','agile','scrum','communication','leadership'
]

const titleCase = (s) => s.replace(/\b\w/g, c => c.toUpperCase())
const unique = (arr) => [...new Set(arr)]
const words = (text) => (text.toLowerCase().match(/[a-z][a-z+#. ]{1,}/g) || []).map(x => x.trim())
function detectedSkills(text) {
  const lower = text.toLowerCase()
  // Match whole skills, so "Java" is not accidentally detected within "JavaScript".
  return skillBank.filter(skill => new RegExp(`(^|[^a-z0-9])${skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z0-9])`, 'i').test(lower))
}
function section(text, terms) { return terms.some(t => text.toLowerCase().includes(t)) }

function inferJobRole(jobDescription = '') {
  const text = jobDescription.toLowerCase()
  if (!text.trim()) return null
  const has = (terms) => terms.some(term => text.includes(term))
  const frontend = has(['frontend', 'front-end', 'front end', 'react', 'angular', 'vue'])
  const backend = has(['backend', 'back-end', 'back end', 'node.js', 'express', 'spring boot'])
  if (has(['full stack', 'full-stack', 'fullstack']) || (frontend && backend)) return { title: 'Full Stack Developer', type: 'Web development' }
  if (has(['machine learning', 'data scientist', 'artificial intelligence', 'tensorflow'])) return { title: 'Machine Learning Engineer', type: 'AI & data' }
  if (has(['data analyst', 'business analyst', 'power bi', 'data analysis'])) return { title: 'Data Analyst', type: 'Data & analytics' }
  if (has(['devops', 'kubernetes', 'cloud engineer', 'site reliability'])) return { title: 'DevOps / Cloud Engineer', type: 'Infrastructure' }
  if (has(['android developer', 'ios developer', 'mobile developer', 'react native'])) return { title: 'Mobile Developer', type: 'Mobile development' }
  if (frontend) return { title: 'Frontend Developer', type: 'Web development' }
  if (backend) return { title: 'Backend Developer', type: 'Web development' }
  if (has(['software engineer', 'software developer', 'developer'])) return { title: 'Software Developer', type: 'Software engineering' }
  return { title: 'Target Role', type: 'Role details detected from this description' }
}

function fileExtension(filename) {
  return filename.slice(filename.lastIndexOf('.')).toLowerCase()
}

function decodeXmlText(xml) {
  return xml.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
}

async function extractFileText(file) {
  const extension = fileExtension(file.originalname)
  if (extension === '.txt') return file.buffer.toString('utf8')
  if (extension === '.pdf') return (await pdf(file.buffer)).text
  if (extension === '.docx') return (await mammoth.extractRawText({ buffer: file.buffer })).value
  if (extension === '.rtf') return file.buffer.toString('utf8').replace(/\\par[d]?/g, '\n').replace(/\\'[0-9a-f]{2}/gi, ' ').replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
  if (extension === '.pptx') {
    const archive = await JSZip.loadAsync(file.buffer)
    const slides = await Promise.all(Object.keys(archive.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/i.test(name)).map(name => archive.files[name].async('string')))
    return slides.map(decodeXmlText).filter(Boolean).join('\n\n')
  }
  throw new Error('That file type is not supported.')
}

function analyze({ resume = '', jobDescription = '' }) {
  if (!resume.trim()) return { error: 'Please add your resume text before running an analysis.' }
  const skills = detectedSkills(resume)
  const jobSkills = jobDescription.trim() ? detectedSkills(jobDescription) : []
  const role = inferJobRole(jobDescription)
  const matched = jobSkills.filter(s => skills.includes(s))
  const missing = jobSkills.filter(s => !skills.includes(s))
  const sections = {
    education: section(resume, ['education','university','college','bachelor','b.tech','bsc','master']),
    experience: section(resume, ['experience','intern','worked','employment','responsibilities']),
    projects: section(resume, ['projects','project','github','built','developed'])
  }
  const base = Math.min(88, 32 + skills.length * 4 + Object.values(sections).filter(Boolean).length * 8)
  const matchScore = jobSkills.length ? Math.round((matched.length / jobSkills.length) * 100) : null
  const score = jobSkills.length ? Math.round(base * .55 + matchScore * .45) : base
  const strengths = [
    ...(skills.length >= 4 ? [`Clear technical foundation across ${Math.min(skills.length, 5)} detected skills.`] : []),
    ...(sections.projects ? ['Project experience is visible to recruiters.'] : []),
    ...(sections.education ? ['Education background is easy to identify.'] : []),
    ...(sections.experience ? ['Professional or internship experience is included.'] : [])
  ]
  const weaknesses = [
    ...(skills.length < 4 ? ['Add a focused Skills section with tools and technologies you use.'] : []),
    ...(!sections.projects ? ['Include 1–2 projects with measurable outcomes and links.'] : []),
    ...(!sections.experience ? ['Highlight internships, volunteering, or relevant practical experience.'] : []),
    ...(jobSkills.length && missing.length > 2 ? ['Several role-specific keywords are missing.'] : [])
  ]
  const suggestions = unique([
    ...(missing.slice(0, 4).map(s => `Add ${titleCase(s)} where it genuinely reflects your experience.`)),
    'Start bullets with action verbs and add metrics where possible.',
    'Keep your summary tailored to the role you are applying for.'
  ]).slice(0, 5)
  const level = score >= 75 ? 'Strong' : score >= 55 ? 'Promising' : 'Needs work'
  return {
    score, matchScore, level, skills: skills.map(titleCase), jobSkills: jobSkills.map(titleCase),
    matched: matched.map(titleCase), missing: missing.map(titleCase), strengths: strengths.slice(0, 4),
    weaknesses: weaknesses.slice(0, 4), suggestions, sections, role
  }
}

app.post('/api/analyze', (req, res) => {
  const result = analyze(req.body || {})
  if (result.error) return res.status(400).json(result)
  res.json(result)
})

app.post('/api/upload', (req, res) => {
  upload.single('resume')(req, res, async (error) => {
    if (error) return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'File is too large. Upload a file up to 5 MB.' : 'Please upload a PDF, DOCX, RTF, PPTX, or TXT file.' })
    if (!req.file) return res.status(400).json({ error: 'Choose a PDF, DOCX, RTF, PPTX, or TXT file.' })
    try {
      const text = await extractFileText(req.file)
      if (!text.trim()) return res.status(422).json({ error: 'No readable text was found in this file. Try pasting the resume text instead.' })
      res.json({ text, filename: req.file.originalname })
    } catch {
      res.status(422).json({ error: 'We could not read this document. Try exporting it as PDF or pasting its text.' })
    }
  })
})

app.post('/api/activity', (req, res) => {
  const event = req.body?.event
  if (!activityEvents.has(event)) return res.status(400).json({ error: 'Unknown activity event.' })
  void recordActivity(event)
  res.status(202).json({ received: true })
})

app.get('/api/developer/activity', (req, res) => {
  if (!process.env.DEVELOPER_ACCESS_KEY) return res.status(503).json({ error: 'Set DEVELOPER_ACCESS_KEY before using this endpoint.' })
  if (req.get('x-developer-key') !== process.env.DEVELOPER_ACCESS_KEY) return res.status(401).json({ error: 'Unauthorized.' })
  res.json({ activities: recentActivity })
})

app.post('/api/interview', (req, res) => {
  const skills = (req.body?.skills || []).slice(0, 5)
  const technical = (skills.length ? skills : ['your core technical skill']).map((skill, i) => ({
    type: 'Technical', difficulty: ['Easy','Medium','Hard'][i % 3],
    question: `How have you used ${skill} in a real project?`,
    tip: `Use STAR: outline the situation, what you built with ${skill}, and the impact.`,
    sampleAnswer: `In my [project name] project, I used ${skill} to solve [a specific user or business problem]. I began by understanding the requirement and breaking it into smaller tasks. I then built [a feature or component], tested it with realistic inputs, and improved it after feedback. One challenge was [a technical challenge]; I addressed it by [your solution]. As a result, the project [measurable outcome, such as reduced load time, improved completion rate, or helped a number of users]. This experience taught me how to use ${skill} not only to write code, but also to make practical engineering decisions.`
  }))
  const answerFor = (question) => {
    if (question.sampleAnswer) return question.sampleAnswer
    if (question.type === 'Project') return 'One project I am proud of is [project name], which I built to solve [problem]. My responsibility was [your role]. I chose [technology stack] because [reason tied to the project]. A key challenge was [challenge], so I compared [option A] and [option B]. I chose [final approach] because it gave the best balance of speed, usability, cost, maintainability, or reliability for this stage. After testing with [users, classmates, or test data], I improved [feature]. The outcome was [measurable result]. If I continued it, I would add [next improvement].'
    if (question.question.startsWith('Tell me')) return 'I am a recent graduate with a strong interest in building useful software. Through coursework and projects, I have developed practical experience with [your strongest skills]. For example, in [project name], I [specific contribution] and learned how to work through [challenge]. I enjoy learning quickly, collaborating with others, and turning a requirement into a clean solution. I am now looking for an entry-level [target role] position where I can contribute to real products, keep improving my technical skills, and grow with an experienced team.'
    return 'While working on [project or team activity], I received feedback that [specific feedback]. I first made sure I understood the concern rather than reacting defensively. Then I reviewed the work, discussed the suggested changes with [mentor or teammate], and created a small plan to improve it. I changed [what you changed] and checked the outcome by [testing, review, or user feedback]. The updated result was [improvement]. This experience taught me that clear feedback is an opportunity to improve the work faster, and I now actively ask for it at important milestones.'
  }
  res.json({ questions: [
    ...technical,
    { type: 'HR', difficulty: 'Easy', question: 'Tell me about yourself and the kind of role you are seeking.', tip: 'Keep it to 60–90 seconds: present skills, one proof point, then your goal.' },
    { type: 'Project', difficulty: 'Medium', question: 'Walk me through a project you are proud of. What trade-offs did you make?', tip: 'Cover the problem, your contribution, stack, challenge, and measurable result.' },
    { type: 'HR', difficulty: 'Medium', question: 'Describe a time you received feedback and what you did with it.', tip: 'Choose an honest example and emphasize the learning and outcome.' }
  ].map(question => ({ ...question, sampleAnswer: answerFor(question) })) })
})

app.listen(process.env.PORT || 3001, () => console.log('API listening on 3001'))

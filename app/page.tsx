'use client'

import { useState, useRef, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Switch } from '@/components/ui/switch'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Phone, PhoneOff, Mic, MicOff, Volume2, VolumeX, Calendar, Clock, FileText, Settings, LayoutDashboard, Mail, Upload, Play, Pause, Search, Filter, Download, ChevronDown, ChevronUp, Trash2, AlertCircle, CheckCircle, Info } from 'lucide-react'
import { uploadAndTrainDocument, getDocuments, deleteDocuments } from '@/lib/ragKnowledgeBase'
import { getSchedule, pauseSchedule, resumeSchedule, getExecutionHistory, cronToHuman } from '@/lib/scheduler'

const VOICE_AGENT_ID = '698e3bd1a96cf8dd37d6a88d'
const RAG_ID = '698e3bb3f5641c2d3c482f12'
const SCHEDULE_ID = '698e3bd7ebe6fd87d1dcc201'

const THEME_VARS = {
  '--background': '35 29% 95%',
  '--foreground': '30 22% 14%',
  '--card': '35 29% 92%',
  '--card-foreground': '30 22% 14%',
  '--popover': '35 29% 90%',
  '--popover-foreground': '30 22% 14%',
  '--primary': '27 61% 26%',
  '--primary-foreground': '35 29% 98%',
  '--secondary': '35 20% 88%',
  '--secondary-foreground': '30 22% 18%',
  '--accent': '43 75% 38%',
  '--accent-foreground': '35 29% 98%',
  '--destructive': '0 84% 60%',
  '--destructive-foreground': '0 0% 98%',
  '--muted': '35 15% 85%',
  '--muted-foreground': '30 20% 45%',
  '--border': '27 61% 26%',
  '--input': '35 15% 75%',
  '--ring': '27 61% 26%',
} as React.CSSProperties

type CallStatus = 'idle' | 'connecting' | 'active' | 'ended'

interface CallLog {
  id: string
  timestamp: Date
  callerId: string
  duration: number
  outcome: 'answered' | 'voicemail' | 'transferred'
  intent: string
  transcript: string
  expanded?: boolean
}

interface Voicemail {
  id: string
  callerId: string
  timestamp: Date
  duration: number
  transcript: string
  status: 'new' | 'reviewed' | 'actioned'
}

interface Appointment {
  id: string
  caller: string
  time: Date
  purpose: string
}

interface Department {
  id: string
  name: string
  extension: string
  description: string
}

interface KnowledgeDocument {
  id: string
  name: string
  uploadedAt: Date
  size: number
}

interface ScheduleData {
  schedule_id: string
  agent_id: string
  cron_expression: string
  timezone: string
  message: string
  is_active: boolean
  next_run_time?: string
}

interface ExecutionRecord {
  execution_id: string
  execution_time: string
  status: string
}

function VoiceCallInterface() {
  const [callStatus, setCallStatus] = useState<CallStatus>('idle')
  const [isMuted, setIsMuted] = useState(false)
  const [isSpeakerOn, setIsSpeakerOn] = useState(true)
  const [transcript, setTranscript] = useState<Array<{ speaker: string; text: string }>>([])
  const [thinkingStatus, setThinkingStatus] = useState('')
  const [error, setError] = useState('')

  const wsRef = useRef<WebSocket | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const nextPlayTimeRef = useRef(0)
  const isMutedRef = useRef(false)

  useEffect(() => {
    isMutedRef.current = isMuted
  }, [isMuted])

  const startCall = async () => {
    try {
      setCallStatus('connecting')
      setError('')
      setTranscript([])
      setThinkingStatus('')
      nextPlayTimeRef.current = 0

      // Step 1: Initialize session
      const response = await fetch('https://voice-sip.studio.lyzr.ai/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: VOICE_AGENT_ID }),
      })

      if (!response.ok) {
        throw new Error(`Session start failed: ${response.status}`)
      }

      const data = await response.json()
      const wsUrl = data?.wsUrl
      const sampleRate = data?.audioConfig?.sampleRate ?? 24000

      if (!wsUrl) {
        throw new Error('No WebSocket URL received')
      }

      // Step 2: Connect WebSocket
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = async () => {
        setCallStatus('active')

        // Step 3: Setup microphone
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
          mediaStreamRef.current = stream

          const audioContext = new AudioContext({ sampleRate })
          audioContextRef.current = audioContext

          const source = audioContext.createMediaStreamSource(stream)
          const processor = audioContext.createScriptProcessor(4096, 1, 1)
          processorRef.current = processor

          processor.onaudioprocess = (e) => {
            if (ws.readyState === WebSocket.OPEN && !isMutedRef.current) {
              const inputData = e.inputBuffer.getChannelData(0)
              const pcm16 = new Int16Array(inputData.length)
              for (let i = 0; i < inputData.length; i++) {
                pcm16[i] = Math.max(-32768, Math.min(32767, inputData[i] * 32768))
              }
              const base64Audio = btoa(String.fromCharCode(...new Uint8Array(pcm16.buffer)))
              ws.send(JSON.stringify({ type: 'audio', audio: base64Audio, sampleRate }))
            }
          }

          // Connect through silent gain to prevent mic echo
          const silentGain = audioContext.createGain()
          silentGain.gain.value = 0
          silentGain.connect(audioContext.destination)
          source.connect(processor)
          processor.connect(silentGain)
        } catch (err) {
          setError('Microphone access denied')
          ws.close()
        }
      }

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data)

          if (msg.type === 'audio' && msg.audio) {
            if (!audioContextRef.current) return

            const binaryString = atob(msg.audio)
            const bytes = new Uint8Array(binaryString.length)
            for (let i = 0; i < binaryString.length; i++) {
              bytes[i] = binaryString.charCodeAt(i)
            }

            const pcm16 = new Int16Array(bytes.buffer)
            const float32 = new Float32Array(pcm16.length)
            for (let i = 0; i < pcm16.length; i++) {
              float32[i] = pcm16[i] / 32768
            }

            const audioBuffer = audioContextRef.current.createBuffer(1, float32.length, sampleRate)
            audioBuffer.getChannelData(0).set(float32)

            const sourceNode = audioContextRef.current.createBufferSource()
            sourceNode.buffer = audioBuffer

            if (isSpeakerOn) {
              sourceNode.connect(audioContextRef.current.destination)
            }

            // Queue audio sequentially
            const now = audioContextRef.current.currentTime
            const startTime = Math.max(now, nextPlayTimeRef.current)
            sourceNode.start(startTime)
            nextPlayTimeRef.current = startTime + audioBuffer.duration
          } else if (msg.type === 'transcript' && msg.text) {
            setTranscript((prev) => [...prev, { speaker: msg.speaker || 'Agent', text: msg.text }])
          } else if (msg.type === 'thinking') {
            setThinkingStatus(msg.status || 'Thinking...')
          } else if (msg.type === 'clear') {
            setThinkingStatus('')
          } else if (msg.type === 'error') {
            setError(msg.message || 'An error occurred')
          }
        } catch (err) {
          console.error('Message parse error:', err)
        }
      }

      ws.onerror = () => {
        setError('WebSocket connection error')
      }

      ws.onclose = () => {
        cleanup()
        if (callStatus === 'active') {
          setCallStatus('ended')
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start call')
      setCallStatus('idle')
    }
  }

  const endCall = () => {
    if (wsRef.current) {
      wsRef.current.close()
    }
    cleanup()
    setCallStatus('ended')
    nextPlayTimeRef.current = 0
  }

  const cleanup = () => {
    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop())
      mediaStreamRef.current = null
    }
    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }
  }

  useEffect(() => {
    return () => {
      if (wsRef.current) {
        wsRef.current.close()
      }
      cleanup()
    }
  }, [])

  return (
    <Card className="border-border">
      <CardHeader>
        <CardTitle className="font-serif text-2xl">Voice Call Interface</CardTitle>
        <CardDescription>Test the AI receptionist by starting a voice call</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Call Status */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={`h-4 w-4 rounded-full ${callStatus === 'active' ? 'bg-green-500 animate-pulse' : callStatus === 'connecting' ? 'bg-yellow-500 animate-pulse' : callStatus === 'ended' ? 'bg-gray-400' : 'bg-gray-300'}`} />
            <span className="font-medium capitalize">{callStatus === 'idle' ? 'Ready' : callStatus}</span>
          </div>
          <Badge variant={callStatus === 'active' ? 'default' : 'secondary'} className="font-sans">
            {callStatus === 'active' ? 'Live Call' : callStatus === 'connecting' ? 'Connecting...' : callStatus === 'ended' ? 'Call Ended' : 'No Active Call'}
          </Badge>
        </div>

        {/* Call Controls */}
        <div className="flex items-center justify-center gap-4">
          {callStatus === 'idle' || callStatus === 'ended' ? (
            <Button onClick={startCall} size="lg" className="gap-2">
              <Phone className="h-5 w-5" />
              Start Test Call
            </Button>
          ) : (
            <>
              <Button onClick={endCall} variant="destructive" size="lg" className="gap-2">
                <PhoneOff className="h-5 w-5" />
                End Call
              </Button>
              <Button onClick={() => setIsMuted(!isMuted)} variant={isMuted ? 'destructive' : 'secondary'} size="lg" className="gap-2">
                {isMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
                {isMuted ? 'Unmute' : 'Mute'}
              </Button>
              <Button onClick={() => setIsSpeakerOn(!isSpeakerOn)} variant={!isSpeakerOn ? 'destructive' : 'secondary'} size="lg" className="gap-2">
                {isSpeakerOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}
                Speaker
              </Button>
            </>
          )}
        </div>

        {/* Thinking Status */}
        {thinkingStatus && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <div className="h-2 w-2 rounded-full bg-primary animate-pulse" />
            {thinkingStatus}
          </div>
        )}

        {/* Error Display */}
        {error && (
          <div className="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/20 rounded-lg text-sm text-destructive">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            {error}
          </div>
        )}

        {/* Transcript Display */}
        <div className="border border-border rounded-lg p-4 bg-card min-h-[300px]">
          <h4 className="font-serif font-semibold mb-3">Live Transcript</h4>
          <ScrollArea className="h-[250px]">
            <div className="space-y-3">
              {transcript.length === 0 ? (
                <p className="text-sm text-muted-foreground italic">Transcript will appear here during the call...</p>
              ) : (
                transcript.map((entry, idx) => (
                  <div key={idx} className={`text-sm ${entry.speaker === 'User' ? 'text-foreground' : 'text-primary'}`}>
                    <span className="font-semibold">{entry.speaker}:</span> {entry.text}
                  </div>
                ))
              )}
            </div>
          </ScrollArea>
        </div>
      </CardContent>
    </Card>
  )
}

function DashboardScreen({ sampleData }: { sampleData: boolean }) {
  const sampleCalls = sampleData ? [
    { id: '1', callerId: '+1 (555) 123-4567', timestamp: new Date(Date.now() - 15 * 60000), duration: 180, outcome: 'answered' as const, intent: 'Schedule appointment' },
    { id: '2', callerId: '+1 (555) 987-6543', timestamp: new Date(Date.now() - 45 * 60000), duration: 120, outcome: 'transferred' as const, intent: 'Billing inquiry' },
    { id: '3', callerId: '+1 (555) 234-5678', timestamp: new Date(Date.now() - 90 * 60000), duration: 60, outcome: 'voicemail' as const, intent: 'General question' },
  ] : []

  const sampleAppointments = sampleData ? [
    { id: '1', caller: 'John Smith', time: new Date(Date.now() + 2 * 3600000), purpose: 'Product consultation' },
    { id: '2', caller: 'Sarah Johnson', time: new Date(Date.now() + 5 * 3600000), purpose: 'Service inquiry' },
    { id: '3', caller: 'Michael Brown', time: new Date(Date.now() + 24 * 3600000), purpose: 'Technical support' },
  ] : []

  return (
    <div className="space-y-6">
      {/* Metrics Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-border">
          <CardHeader className="pb-3">
            <CardDescription className="font-sans">Today's Calls</CardDescription>
            <CardTitle className="font-serif text-3xl">{sampleData ? '24' : '0'}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-1 text-sm text-green-600">
              <span>↑</span>
              <span>{sampleData ? '+12%' : '0%'} vs yesterday</span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="pb-3">
            <CardDescription className="font-sans">Avg Duration</CardDescription>
            <CardTitle className="font-serif text-3xl">{sampleData ? '3m 42s' : '0m 0s'}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-1 text-sm text-muted-foreground">
              <span>—</span>
              <span>{sampleData ? '-5%' : '0%'} vs yesterday</span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="pb-3">
            <CardDescription className="font-sans">Appointments</CardDescription>
            <CardTitle className="font-serif text-3xl">{sampleData ? '8' : '0'}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-1 text-sm text-green-600">
              <span>↑</span>
              <span>{sampleData ? '+25%' : '0%'} vs yesterday</span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="pb-3">
            <CardDescription className="font-sans">Pending Voicemails</CardDescription>
            <CardTitle className="font-serif text-3xl">{sampleData ? '3' : '0'}</CardTitle>
          </CardHeader>
          <CardContent>
            {sampleData ? (
              <Badge variant="destructive" className="font-sans">Needs attention</Badge>
            ) : (
              <span className="text-sm text-muted-foreground">All clear</span>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Voice Interface */}
      <VoiceCallInterface />

      {/* Recent Calls & Appointments Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent Calls */}
        <Card className="border-border">
          <CardHeader>
            <CardTitle className="font-serif">Recent Calls</CardTitle>
            <CardDescription>Latest incoming calls handled</CardDescription>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[300px]">
              <div className="space-y-3">
                {sampleCalls.length === 0 ? (
                  <p className="text-sm text-muted-foreground italic">No calls yet. Enable sample data to see examples.</p>
                ) : (
                  sampleCalls.map((call) => (
                    <div key={call.id} className="border border-border rounded-lg p-3 bg-card space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-sm">{call.callerId}</span>
                        <Badge variant={call.outcome === 'answered' ? 'default' : call.outcome === 'transferred' ? 'secondary' : 'outline'} className="font-sans text-xs">
                          {call.outcome}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>{call.timestamp.toLocaleTimeString()}</span>
                        <span>{Math.floor(call.duration / 60)}m {call.duration % 60}s</span>
                      </div>
                      <div className="text-xs text-foreground">Intent: {call.intent}</div>
                    </div>
                  ))
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        {/* Upcoming Appointments */}
        <Card className="border-border">
          <CardHeader>
            <CardTitle className="font-serif">Upcoming Appointments</CardTitle>
            <CardDescription>Scheduled via voice calls</CardDescription>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[300px]">
              <div className="space-y-3">
                {sampleAppointments.length === 0 ? (
                  <p className="text-sm text-muted-foreground italic">No appointments scheduled. Enable sample data to see examples.</p>
                ) : (
                  sampleAppointments.map((appt) => (
                    <div key={appt.id} className="border border-border rounded-lg p-3 bg-card space-y-2">
                      <div className="flex items-center gap-2">
                        <Calendar className="h-4 w-4 text-primary" />
                        <span className="font-medium text-sm">{appt.caller}</span>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Clock className="h-3 w-3" />
                        <span>{appt.time.toLocaleString()}</span>
                      </div>
                      <div className="text-xs text-foreground">{appt.purpose}</div>
                      <div className="flex gap-2 mt-2">
                        <Button size="sm" variant="outline" className="text-xs h-7">Reschedule</Button>
                        <Button size="sm" variant="outline" className="text-xs h-7">Cancel</Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function CallLogsScreen({ sampleData }: { sampleData: boolean }) {
  const [expandedRow, setExpandedRow] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [outcomeFilter, setOutcomeFilter] = useState('all')

  const sampleLogs: CallLog[] = sampleData ? [
    { id: '1', timestamp: new Date(Date.now() - 15 * 60000), callerId: '+1 (555) 123-4567', duration: 180, outcome: 'answered', intent: 'Schedule appointment', transcript: 'User: Hi, I need to schedule an appointment.\nAgent: I\'d be happy to help you schedule an appointment. What date and time works best for you?\nUser: How about tomorrow at 2 PM?\nAgent: Perfect! I\'ve scheduled your appointment for tomorrow at 2:00 PM. You\'ll receive a confirmation email shortly.' },
    { id: '2', timestamp: new Date(Date.now() - 45 * 60000), callerId: '+1 (555) 987-6543', duration: 120, outcome: 'transferred', intent: 'Billing inquiry', transcript: 'User: I have a question about my bill.\nAgent: I understand you have a billing question. Let me transfer you to our billing department for detailed assistance.\nUser: Okay, thank you.' },
    { id: '3', timestamp: new Date(Date.now() - 90 * 60000), callerId: '+1 (555) 234-5678', duration: 60, outcome: 'voicemail', intent: 'General question', transcript: 'User: Hello, is anyone there?\n[No response - voicemail left]' },
    { id: '4', timestamp: new Date(Date.now() - 2 * 3600000), callerId: '+1 (555) 345-6789', duration: 240, outcome: 'answered', intent: 'Product information', transcript: 'User: Can you tell me about your products?\nAgent: Absolutely! We offer a wide range of products. What specific category are you interested in?' },
    { id: '5', timestamp: new Date(Date.now() - 3 * 3600000), callerId: '+1 (555) 456-7890', duration: 90, outcome: 'transferred', intent: 'Technical support', transcript: 'User: I\'m having technical issues.\nAgent: I\'ll connect you with our technical support team right away.' },
  ] : []

  const filteredLogs = sampleLogs.filter((log) => {
    const matchesSearch = log.callerId.includes(searchQuery) || log.intent.toLowerCase().includes(searchQuery.toLowerCase())
    const matchesOutcome = outcomeFilter === 'all' || log.outcome === outcomeFilter
    return matchesSearch && matchesOutcome
  })

  return (
    <div className="space-y-6">
      {/* Filter Bar */}
      <Card className="border-border">
        <CardContent className="pt-6">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex-1 min-w-[200px]">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input placeholder="Search by caller or intent..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-10" />
              </div>
            </div>
            <Select value={outcomeFilter} onValueChange={setOutcomeFilter}>
              <SelectTrigger className="w-[180px]">
                <SelectValue placeholder="Filter by outcome" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Outcomes</SelectItem>
                <SelectItem value="answered">Answered</SelectItem>
                <SelectItem value="voicemail">Voicemail</SelectItem>
                <SelectItem value="transferred">Transferred</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" className="gap-2">
              <Download className="h-4 w-4" />
              Export
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Call Logs Table */}
      <Card className="border-border">
        <CardHeader>
          <CardTitle className="font-serif">Call History</CardTitle>
          <CardDescription>Complete log of all incoming calls</CardDescription>
        </CardHeader>
        <CardContent>
          {filteredLogs.length === 0 ? (
            <p className="text-sm text-muted-foreground italic text-center py-8">No call logs available. Enable sample data to see examples.</p>
          ) : (
            <div className="border border-border rounded-lg overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date/Time</TableHead>
                    <TableHead>Caller ID</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Intent</TableHead>
                    <TableHead>Outcome</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredLogs.map((log) => (
                    <>
                      <TableRow key={log.id}>
                        <TableCell className="font-sans text-sm">{log.timestamp.toLocaleString()}</TableCell>
                        <TableCell className="font-sans text-sm">{log.callerId}</TableCell>
                        <TableCell className="font-sans text-sm">{Math.floor(log.duration / 60)}m {log.duration % 60}s</TableCell>
                        <TableCell className="font-sans text-sm">{log.intent}</TableCell>
                        <TableCell>
                          <Badge variant={log.outcome === 'answered' ? 'default' : log.outcome === 'transferred' ? 'secondary' : 'outline'} className="font-sans">
                            {log.outcome}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Button variant="ghost" size="sm" onClick={() => setExpandedRow(expandedRow === log.id ? null : log.id)} className="gap-1">
                            {expandedRow === log.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                            Transcript
                          </Button>
                        </TableCell>
                      </TableRow>
                      {expandedRow === log.id && (
                        <TableRow>
                          <TableCell colSpan={6} className="bg-muted/50">
                            <div className="p-4 space-y-2">
                              <h5 className="font-semibold text-sm">Full Transcript:</h5>
                              <div className="text-sm whitespace-pre-wrap font-sans bg-card p-3 rounded border border-border">
                                {log.transcript}
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function VoicemailsScreen({ sampleData }: { sampleData: boolean }) {
  const [statusFilter, setStatusFilter] = useState('all')

  const sampleVoicemails: Voicemail[] = sampleData ? [
    { id: '1', callerId: '+1 (555) 111-2222', timestamp: new Date(Date.now() - 30 * 60000), duration: 45, transcript: 'Hi, this is Jane calling about the quote I requested. Please call me back at your earliest convenience. Thank you!', status: 'new' },
    { id: '2', callerId: '+1 (555) 333-4444', timestamp: new Date(Date.now() - 2 * 3600000), duration: 60, transcript: 'Hello, I tried calling earlier but no one answered. I need help with my order. Please contact me.', status: 'reviewed' },
    { id: '3', callerId: '+1 (555) 555-6666', timestamp: new Date(Date.now() - 5 * 3600000), duration: 30, transcript: 'Just wanted to confirm my appointment for tomorrow. Thanks!', status: 'actioned' },
  ] : []

  const filteredVoicemails = statusFilter === 'all' ? sampleVoicemails : sampleVoicemails.filter((vm) => vm.status === statusFilter)

  return (
    <div className="space-y-6">
      {/* Filters */}
      <Card className="border-border">
        <CardContent className="pt-6">
          <div className="flex items-center gap-4">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[180px]">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="new">New</SelectItem>
                <SelectItem value="reviewed">Reviewed</SelectItem>
                <SelectItem value="actioned">Actioned</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Voicemail Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredVoicemails.length === 0 ? (
          <Card className="border-border col-span-full">
            <CardContent className="pt-6">
              <p className="text-sm text-muted-foreground italic text-center">No voicemails available. Enable sample data to see examples.</p>
            </CardContent>
          </Card>
        ) : (
          filteredVoicemails.map((vm) => (
            <Card key={vm.id} className="border-border">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center text-primary font-semibold">
                      {vm.callerId.slice(-4)}
                    </div>
                    <div>
                      <CardTitle className="font-serif text-base">{vm.callerId}</CardTitle>
                      <CardDescription className="text-xs">{vm.timestamp.toLocaleString()}</CardDescription>
                    </div>
                  </div>
                  <Badge variant={vm.status === 'new' ? 'default' : vm.status === 'reviewed' ? 'secondary' : 'outline'} className="font-sans text-xs">
                    {vm.status}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Clock className="h-4 w-4" />
                  <span>{vm.duration}s</span>
                </div>
                <div className="text-sm font-sans bg-muted/50 p-3 rounded border border-border">
                  {vm.transcript}
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" className="flex-1 gap-1">
                    <CheckCircle className="h-3 w-3" />
                    Mark Reviewed
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1">
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  )
}

function SettingsScreen({ sampleData }: { sampleData: boolean }) {
  const [greeting, setGreeting] = useState('Thank you for calling. This is your AI receptionist. How may I help you today?')
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [uploadSuccess, setUploadSuccess] = useState('')
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([])
  const [loadingDocs, setLoadingDocs] = useState(false)
  const [departments, setDepartments] = useState<Department[]>(
    sampleData ? [
      { id: '1', name: 'Sales', extension: '101', description: 'Product inquiries and purchases' },
      { id: '2', name: 'Support', extension: '102', description: 'Technical assistance' },
      { id: '3', name: 'Billing', extension: '103', description: 'Payment and invoice questions' },
    ] : []
  )
  const [scheduleData, setScheduleData] = useState<ScheduleData | null>(null)
  const [executionHistory, setExecutionHistory] = useState<ExecutionRecord[]>([])
  const [loadingSchedule, setLoadingSchedule] = useState(false)

  useEffect(() => {
    loadDocuments()
    loadScheduleData()
  }, [])

  const loadDocuments = async () => {
    try {
      setLoadingDocs(true)
      const docs = await getDocuments(RAG_ID)
      if (Array.isArray(docs)) {
        setDocuments(
          docs.map((doc: any) => ({
            id: doc?.id ?? doc?.file_id ?? Math.random().toString(),
            name: doc?.name ?? doc?.filename ?? 'Unknown',
            uploadedAt: new Date(doc?.created_at ?? doc?.uploaded_at ?? Date.now()),
            size: doc?.size ?? 0,
          }))
        )
      }
    } catch (err) {
      console.error('Failed to load documents:', err)
    } finally {
      setLoadingDocs(false)
    }
  }

  const loadScheduleData = async () => {
    try {
      setLoadingSchedule(true)
      const schedule = await getSchedule(SCHEDULE_ID)
      if (schedule) {
        setScheduleData(schedule as ScheduleData)
      }
      const history = await getExecutionHistory(SCHEDULE_ID)
      if (Array.isArray(history)) {
        setExecutionHistory(history.slice(0, 20))
      }
    } catch (err) {
      console.error('Failed to load schedule:', err)
    } finally {
      setLoadingSchedule(false)
    }
  }

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      setUploading(true)
      setUploadProgress(0)
      setUploadError('')
      setUploadSuccess('')

      const progressInterval = setInterval(() => {
        setUploadProgress((prev) => Math.min(prev + 10, 90))
      }, 200)

      await uploadAndTrainDocument(RAG_ID, file)

      clearInterval(progressInterval)
      setUploadProgress(100)
      setUploadSuccess(`${file.name} uploaded successfully!`)
      setTimeout(() => {
        setUploadProgress(0)
        setUploadSuccess('')
        loadDocuments()
      }, 2000)
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  const handleDeleteDocument = async (docId: string) => {
    try {
      await deleteDocuments(RAG_ID, [docId])
      loadDocuments()
    } catch (err) {
      console.error('Failed to delete document:', err)
    }
  }

  const handlePauseResume = async () => {
    try {
      if (scheduleData?.is_active) {
        await pauseSchedule(SCHEDULE_ID)
      } else {
        await resumeSchedule(SCHEDULE_ID)
      }
      await loadScheduleData()
    } catch (err) {
      console.error('Failed to update schedule:', err)
    }
  }

  return (
    <div className="space-y-6">
      <Tabs defaultValue="greeting" className="w-full">
        <TabsList className="grid w-full grid-cols-5 mb-6">
          <TabsTrigger value="greeting">Greeting</TabsTrigger>
          <TabsTrigger value="knowledge">Knowledge Base</TabsTrigger>
          <TabsTrigger value="routing">Call Routing</TabsTrigger>
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="schedule">Schedule</TabsTrigger>
        </TabsList>

        <TabsContent value="greeting">
          <Card className="border-border">
            <CardHeader>
              <CardTitle className="font-serif">Greeting Configuration</CardTitle>
              <CardDescription>Customize the AI receptionist's greeting message</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="greeting">Greeting Message</Label>
                <Textarea id="greeting" value={greeting} onChange={(e) => setGreeting(e.target.value)} rows={4} className="font-sans" />
              </div>
              <Button className="gap-2">
                <CheckCircle className="h-4 w-4" />
                Save Greeting
              </Button>
            </CardContent>
          </Card>

          <Card className="border-border mt-6">
            <CardHeader>
              <CardTitle className="font-serif">Business Hours</CardTitle>
              <CardDescription>Set availability for the AI receptionist</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Monday - Friday</Label>
                  <div className="flex gap-2">
                    <Input type="time" defaultValue="09:00" className="font-sans" />
                    <span className="flex items-center">to</span>
                    <Input type="time" defaultValue="17:00" className="font-sans" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Weekend</Label>
                  <div className="flex gap-2">
                    <Input type="time" defaultValue="10:00" className="font-sans" />
                    <span className="flex items-center">to</span>
                    <Input type="time" defaultValue="14:00" className="font-sans" />
                  </div>
                </div>
              </div>
              <Button className="gap-2">
                <CheckCircle className="h-4 w-4" />
                Save Hours
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="knowledge">
          <Card className="border-border">
            <CardHeader>
              <CardTitle className="font-serif">Knowledge Base Management</CardTitle>
              <CardDescription>Upload documents for the AI to reference during calls</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* RAG ID Display */}
              <div className="bg-muted/50 p-4 rounded-lg border border-border">
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-xs text-muted-foreground">Knowledge Base ID</Label>
                    <p className="font-mono text-sm mt-1">{RAG_ID}</p>
                  </div>
                  <Badge variant="outline" className="font-sans">Active</Badge>
                </div>
              </div>

              {/* Upload Area */}
              <div className="border-2 border-dashed border-border rounded-lg p-8 text-center space-y-4">
                <Upload className="h-12 w-12 mx-auto text-muted-foreground" />
                <div>
                  <Label htmlFor="file-upload" className="cursor-pointer">
                    <span className="text-primary hover:underline font-medium">Click to upload</span>
                    <span className="text-muted-foreground"> or drag and drop</span>
                  </Label>
                  <Input id="file-upload" type="file" className="hidden" accept=".pdf,.txt,.docx" onChange={handleFileUpload} disabled={uploading} />
                  <p className="text-xs text-muted-foreground mt-2">PDF, TXT, or DOCX up to 10MB</p>
                </div>

                {uploading && (
                  <div className="space-y-2">
                    <div className="h-2 bg-muted rounded-full overflow-hidden">
                      <div className="h-full bg-primary transition-all duration-300" style={{ width: `${uploadProgress}%` }} />
                    </div>
                    <p className="text-sm text-muted-foreground">Uploading... {uploadProgress}%</p>
                  </div>
                )}

                {uploadError && (
                  <div className="flex items-center justify-center gap-2 text-sm text-destructive">
                    <AlertCircle className="h-4 w-4" />
                    {uploadError}
                  </div>
                )}

                {uploadSuccess && (
                  <div className="flex items-center justify-center gap-2 text-sm text-green-600">
                    <CheckCircle className="h-4 w-4" />
                    {uploadSuccess}
                  </div>
                )}
              </div>

              {/* Documents List */}
              <div className="space-y-3">
                <h4 className="font-semibold text-sm">Uploaded Documents</h4>
                {loadingDocs ? (
                  <p className="text-sm text-muted-foreground italic">Loading documents...</p>
                ) : documents.length === 0 ? (
                  <p className="text-sm text-muted-foreground italic">No documents uploaded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {documents.map((doc) => (
                      <div key={doc.id} className="flex items-center justify-between p-3 border border-border rounded-lg bg-card">
                        <div className="flex items-center gap-3">
                          <FileText className="h-5 w-5 text-primary" />
                          <div>
                            <p className="text-sm font-medium">{doc.name}</p>
                            <p className="text-xs text-muted-foreground">
                              Uploaded {doc.uploadedAt.toLocaleDateString()} • {(doc.size / 1024).toFixed(1)} KB
                            </p>
                          </div>
                        </div>
                        <Button variant="ghost" size="sm" onClick={() => handleDeleteDocument(doc.id)} className="gap-1">
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="routing">
          <Card className="border-border">
            <CardHeader>
              <CardTitle className="font-serif">Call Routing Configuration</CardTitle>
              <CardDescription>Manage departments and call transfer rules</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Button className="gap-2">
                <span>+</span>
                Add Department
              </Button>

              {departments.length === 0 ? (
                <p className="text-sm text-muted-foreground italic">No departments configured. Enable sample data to see examples.</p>
              ) : (
                <div className="border border-border rounded-lg overflow-hidden">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Department</TableHead>
                        <TableHead>Extension</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {departments.map((dept) => (
                        <TableRow key={dept.id}>
                          <TableCell className="font-medium">{dept.name}</TableCell>
                          <TableCell className="font-mono">{dept.extension}</TableCell>
                          <TableCell className="text-sm text-muted-foreground">{dept.description}</TableCell>
                          <TableCell>
                            <Button variant="ghost" size="sm">Edit</Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="calendar">
          <Card className="border-border">
            <CardHeader>
              <CardTitle className="font-serif">Calendar Integration</CardTitle>
              <CardDescription>Configure appointment scheduling settings</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between p-4 border border-border rounded-lg bg-card">
                <div className="flex items-center gap-3">
                  <Calendar className="h-5 w-5 text-primary" />
                  <div>
                    <p className="font-medium text-sm">Google Calendar</p>
                    <p className="text-xs text-muted-foreground">
                      {sampleData ? 'Connected to business@company.com' : 'Not connected'}
                    </p>
                  </div>
                </div>
                <Badge variant={sampleData ? 'default' : 'secondary'} className="font-sans">
                  {sampleData ? 'Connected' : 'Disconnected'}
                </Badge>
              </div>

              <div className="space-y-2">
                <Label>Default Appointment Duration</Label>
                <Select defaultValue="30">
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="15">15 minutes</SelectItem>
                    <SelectItem value="30">30 minutes</SelectItem>
                    <SelectItem value="45">45 minutes</SelectItem>
                    <SelectItem value="60">60 minutes</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Buffer Time Between Appointments</Label>
                <Select defaultValue="5">
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">No buffer</SelectItem>
                    <SelectItem value="5">5 minutes</SelectItem>
                    <SelectItem value="10">10 minutes</SelectItem>
                    <SelectItem value="15">15 minutes</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <Button className="gap-2">
                <CheckCircle className="h-4 w-4" />
                Save Calendar Settings
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schedule">
          <Card className="border-border">
            <CardHeader>
              <CardTitle className="font-serif">Schedule Management</CardTitle>
              <CardDescription>Configure automated voice receptionist availability</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {loadingSchedule ? (
                <p className="text-sm text-muted-foreground italic">Loading schedule data...</p>
              ) : (
                <>
                  {/* Schedule Status */}
                  <div className="bg-muted/50 p-4 rounded-lg border border-border space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <Label className="text-xs text-muted-foreground">Schedule Status</Label>
                        <p className="font-medium mt-1">{scheduleData?.is_active ? 'Active' : 'Paused'}</p>
                      </div>
                      <Badge variant={scheduleData?.is_active ? 'default' : 'secondary'} className="font-sans">
                        {scheduleData?.is_active ? 'Running' : 'Paused'}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch checked={scheduleData?.is_active ?? false} onCheckedChange={handlePauseResume} />
                      <Label className="text-sm cursor-pointer">{scheduleData?.is_active ? 'Pause' : 'Resume'} schedule</Label>
                    </div>
                  </div>

                  {/* Schedule Details */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">Cron Expression</Label>
                      <p className="font-mono text-sm bg-card p-2 rounded border border-border">{scheduleData?.cron_expression ?? '* * * * *'}</p>
                      <p className="text-xs text-muted-foreground">
                        {scheduleData?.cron_expression ? cronToHuman(scheduleData.cron_expression) : 'Every minute (24/7 availability)'}
                      </p>
                    </div>
                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">Timezone</Label>
                      <p className="text-sm bg-card p-2 rounded border border-border">{scheduleData?.timezone ?? 'America/New_York'}</p>
                    </div>
                  </div>

                  {scheduleData?.next_run_time && (
                    <div className="bg-muted/50 p-4 rounded-lg border border-border">
                      <Label className="text-xs text-muted-foreground">Next Run Time</Label>
                      <p className="text-sm mt-1">{new Date(scheduleData.next_run_time).toLocaleString()}</p>
                    </div>
                  )}

                  {/* Run History */}
                  <div className="space-y-3">
                    <h4 className="font-semibold text-sm">Run History (Last 20)</h4>
                    {executionHistory.length === 0 ? (
                      <p className="text-sm text-muted-foreground italic">No execution history available yet.</p>
                    ) : (
                      <div className="border border-border rounded-lg overflow-hidden">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Execution Time</TableHead>
                              <TableHead>Status</TableHead>
                              <TableHead>Execution ID</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {executionHistory.map((record) => (
                              <TableRow key={record.execution_id}>
                                <TableCell className="font-sans text-sm">
                                  {new Date(record.execution_time).toLocaleString()}
                                </TableCell>
                                <TableCell>
                                  <Badge variant={record.status === 'success' ? 'default' : 'destructive'} className="font-sans">
                                    {record.status}
                                  </Badge>
                                </TableCell>
                                <TableCell className="font-mono text-xs text-muted-foreground">
                                  {record.execution_id.slice(0, 16)}...
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>

                  <Button variant="outline" className="gap-2">
                    <Settings className="h-4 w-4" />
                    Edit Schedule
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}

export default function Home() {
  const [activeScreen, setActiveScreen] = useState('dashboard')
  const [sampleData, setSampleData] = useState(false)

  return (
    <div style={THEME_VARS} className="min-h-screen bg-background font-sans">
      <div className="flex h-screen overflow-hidden">
        {/* Sidebar */}
        <aside className="w-64 bg-card border-r border-border flex flex-col">
          <div className="p-6 border-b border-border">
            <h1 className="font-serif text-2xl font-bold text-foreground">Voice Receptionist</h1>
            <p className="text-xs text-muted-foreground mt-1">AI-Powered Call Management</p>
          </div>

          <nav className="flex-1 p-4 space-y-2">
            <button onClick={() => setActiveScreen('dashboard')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${activeScreen === 'dashboard' ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted'}`}>
              <LayoutDashboard className="h-5 w-5" />
              Dashboard
            </button>
            <button onClick={() => setActiveScreen('logs')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${activeScreen === 'logs' ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted'}`}>
              <Phone className="h-5 w-5" />
              Call Logs
            </button>
            <button onClick={() => setActiveScreen('voicemails')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${activeScreen === 'voicemails' ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted'}`}>
              <Mail className="h-5 w-5" />
              Voicemails
            </button>
            <button onClick={() => setActiveScreen('settings')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${activeScreen === 'settings' ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted'}`}>
              <Settings className="h-5 w-5" />
              Settings
            </button>
          </nav>

          {/* Agent Info */}
          <div className="p-4 border-t border-border">
            <div className="bg-muted/50 rounded-lg p-3 space-y-2">
              <div className="flex items-center gap-2">
                <div className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
                <p className="text-xs font-medium">Voice Agent Active</p>
              </div>
              <p className="text-xs text-muted-foreground">AI Receptionist powered by Lyzr Voice Agent</p>
            </div>
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 overflow-y-auto">
          {/* Header */}
          <header className="bg-card border-b border-border px-8 py-4 sticky top-0 z-10">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-serif text-2xl font-bold text-foreground capitalize">{activeScreen === 'logs' ? 'Call Logs' : activeScreen}</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  {activeScreen === 'dashboard' && 'Monitor calls and test the voice interface'}
                  {activeScreen === 'logs' && 'Review complete call history and transcripts'}
                  {activeScreen === 'voicemails' && 'Manage voicemail messages'}
                  {activeScreen === 'settings' && 'Configure receptionist behavior and integrations'}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 bg-muted/50 px-4 py-2 rounded-lg border border-border">
                  <Switch checked={sampleData} onCheckedChange={setSampleData} />
                  <Label className="text-sm cursor-pointer">Sample Data</Label>
                </div>
              </div>
            </div>
          </header>

          {/* Screen Content */}
          <div className="p-8">
            {activeScreen === 'dashboard' && <DashboardScreen sampleData={sampleData} />}
            {activeScreen === 'logs' && <CallLogsScreen sampleData={sampleData} />}
            {activeScreen === 'voicemails' && <VoicemailsScreen sampleData={sampleData} />}
            {activeScreen === 'settings' && <SettingsScreen sampleData={sampleData} />}
          </div>
        </main>
      </div>
    </div>
  )
}

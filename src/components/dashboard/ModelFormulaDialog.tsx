'use client';

import { useState, useEffect } from 'react';
import {
    Info,
    BrainCircuit,
    Code2,
    BookOpen,
    Layers,
    Copy,
    Check,
    Calculator,
    Sparkles,
    TrendingUp,
    ShieldAlert,
    Lightbulb
} from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { MODEL_FORMULAS, SportModelFormula } from '@/lib/model-formula-data';

interface ModelFormulaDialogProps {
    currentSport?: string;
}

type ViewMode = 'both' | 'human' | 'code';

export function ModelFormulaDialog({ currentSport = 'NFL' }: ModelFormulaDialogProps) {
    const [activeSport, setActiveSport] = useState<string>(currentSport.toUpperCase());
    const [viewMode, setViewMode] = useState<ViewMode>('both');
    const [copiedId, setCopiedId] = useState<string | null>(null);

    // Update activeSport if parent changes
    useEffect(() => {
        if (currentSport) {
            setActiveSport(currentSport.toUpperCase());
        }
    }, [currentSport]);

    const sports = [
        { id: 'NFL', label: 'NFL' },
        { id: 'NBA', label: 'NBA' },
        { id: 'MLB', label: 'MLB' },
        { id: 'NCAAM', label: 'NCAAM' },
        { id: 'UCL', label: 'UCL' },
        { id: 'EPL', label: 'EPL' },
        { id: 'NHL', label: 'NHL' },
    ];

    const currentModel: SportModelFormula = MODEL_FORMULAS[activeSport] || MODEL_FORMULAS.NFL;

    const handleCopy = (id: string, text: string) => {
        navigator.clipboard.writeText(text);
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 2000);
    };

    return (
        <Dialog>
            <DialogTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 rounded-full bg-slate-800 hover:bg-slate-700 border border-slate-700 transition-colors"
                    title={`View ${activeSport} Mathematical & Intuitive Formulas`}
                >
                    <Info className="h-4 w-4 text-slate-300" />
                </Button>
            </DialogTrigger>
            <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto bg-slate-950 border-slate-800 text-slate-200 shadow-2xl p-4 sm:p-6">
                <DialogHeader className="border-b border-slate-800/80 pb-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <DialogTitle className="text-xl sm:text-2xl font-black flex items-center gap-2.5 text-white">
                            <BrainCircuit className="h-6 w-6 text-indigo-400 shrink-0" />
                            <span>{currentModel.name}</span>
                        </DialogTitle>
                        <Badge variant="outline" className="bg-indigo-950/60 text-indigo-300 border-indigo-700/50 text-xs px-2.5 py-1 w-fit">
                            {currentModel.engineBadge}
                        </Badge>
                    </div>

                    <DialogDescription className="text-slate-400 text-xs sm:text-sm">
                        {currentModel.subtitle}
                    </DialogDescription>

                    {/* Sport Switcher Tabs */}
                    <div className="flex items-center gap-1.5 overflow-x-auto pt-1 no-scrollbar">
                        {sports.map(s => (
                            <button
                                key={s.id}
                                onClick={() => setActiveSport(s.id)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                                    activeSport === s.id
                                        ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/30'
                                        : 'bg-slate-900 text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-800'
                                }`}
                            >
                                {s.label}
                            </button>
                        ))}
                    </div>

                    {/* View Mode Switcher */}
                    <div className="flex items-center justify-between pt-2">
                        <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider hidden sm:inline">
                            Explanation Style:
                        </span>
                        <div className="flex items-center bg-slate-900 p-1 rounded-lg border border-slate-800 gap-1 w-full sm:w-auto">
                            <button
                                onClick={() => setViewMode('both')}
                                className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                                    viewMode === 'both'
                                        ? 'bg-indigo-600 text-white shadow-sm'
                                        : 'text-slate-400 hover:text-white'
                                }`}
                            >
                                <Layers className="h-3.5 w-3.5" />
                                <span>Combined</span>
                            </button>
                            <button
                                onClick={() => setViewMode('human')}
                                className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                                    viewMode === 'human'
                                        ? 'bg-amber-600 text-white shadow-sm'
                                        : 'text-slate-400 hover:text-white'
                                }`}
                            >
                                <BookOpen className="h-3.5 w-3.5" />
                                <span>Plain English</span>
                            </button>
                            <button
                                onClick={() => setViewMode('code')}
                                className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                                    viewMode === 'code'
                                        ? 'bg-emerald-600 text-white shadow-sm'
                                        : 'text-slate-400 hover:text-white'
                                }`}
                            >
                                <Code2 className="h-3.5 w-3.5" />
                                <span>Code & Math</span>
                            </button>
                        </div>
                    </div>
                </DialogHeader>

                {/* Model Overview Banner */}
                <div className="my-4 bg-slate-900/80 rounded-xl p-4 border border-slate-800/80 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-400">
                        <Sparkles className="h-4 w-4" />
                        <span>Model Architecture Summary</span>
                    </div>

                    {(viewMode === 'both' || viewMode === 'human') && (
                        <div className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                            <span className="font-semibold text-amber-300">💡 Plain English: </span>
                            {currentModel.overview.human}
                        </div>
                    )}

                    {(viewMode === 'both' || viewMode === 'code') && (
                        <div className="text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-800/60 pt-2 font-mono">
                            <span className="font-semibold text-emerald-400 font-sans">💻 Statistical Framework: </span>
                            {currentModel.overview.math}
                        </div>
                    )}
                </div>

                {/* Calculation Sections */}
                <div className="space-y-6">
                    {currentModel.sections.map((sec, idx) => (
                        <div
                            key={sec.id}
                            className="bg-slate-900/60 rounded-xl border border-slate-800 overflow-hidden shadow-lg transition-all hover:border-slate-700/80"
                        >
                            {/* Section Header */}
                            <div className="bg-slate-900 px-4 py-3 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5">
                                    <span className="h-6 w-6 rounded-full bg-indigo-950 border border-indigo-700/60 text-indigo-300 flex items-center justify-center text-xs font-black shrink-0">
                                        {idx + 1}
                                    </span>
                                    <h3 className="text-sm sm:text-base font-bold text-white tracking-tight">
                                        {sec.title}
                                    </h3>
                                </div>
                                <Badge variant="secondary" className="bg-slate-800 text-slate-300 text-[11px] w-fit">
                                    {sec.category}
                                </Badge>
                            </div>

                            <div className="p-4 sm:p-5 space-y-5">
                                {/* Human Readable Panel */}
                                {(viewMode === 'both' || viewMode === 'human') && (
                                    <div className="space-y-3 bg-amber-950/15 border border-amber-900/30 rounded-lg p-3.5 sm:p-4">
                                        <div className="flex items-center gap-2 text-xs font-bold text-amber-400 uppercase tracking-wider">
                                            <Lightbulb className="h-4 w-4" />
                                            <span>Human-Readable Explanation</span>
                                        </div>

                                        <p className="text-xs sm:text-sm text-slate-200 font-medium leading-relaxed">
                                            {sec.human.summary}
                                        </p>

                                        <div className="space-y-1.5 text-xs text-slate-300">
                                            <div className="font-semibold text-amber-300/90 flex items-center gap-1.5">
                                                <span>How It Works:</span>
                                            </div>
                                            <p className="leading-relaxed text-slate-300">
                                                {sec.human.howItWorks}
                                            </p>
                                        </div>

                                        <div className="bg-slate-950/60 rounded-md p-2.5 border border-amber-900/20 text-xs space-y-1">
                                            <span className="font-bold text-amber-300 block">📊 Real Example:</span>
                                            <p className="text-slate-300 leading-relaxed font-sans">
                                                {sec.human.example}
                                            </p>
                                        </div>

                                        <div className="flex items-start gap-2 pt-1 text-xs text-emerald-400">
                                            <TrendingUp className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
                                            <span>
                                                <strong className="text-emerald-300">Bettor Takeaway:</strong> {sec.human.bettorTakeaway}
                                            </span>
                                        </div>
                                    </div>
                                )}

                                {/* Code & Math Panel */}
                                {(viewMode === 'both' || viewMode === 'code') && (
                                    <div className="space-y-3 bg-slate-950 border border-slate-800/90 rounded-lg p-3.5 sm:p-4 font-mono">
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-2 text-xs font-bold text-emerald-400 uppercase tracking-wider">
                                                <Code2 className="h-4 w-4" />
                                                <span>Code &amp; Mathematical Implementation</span>
                                            </div>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => handleCopy(sec.id, sec.code.snippet)}
                                                className="h-7 text-xs text-slate-400 hover:text-white px-2 hover:bg-slate-800"
                                            >
                                                {copiedId === sec.id ? (
                                                    <>
                                                        <Check className="h-3 w-3 text-emerald-400 mr-1" />
                                                        <span className="text-emerald-400">Copied</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <Copy className="h-3 w-3 mr-1" />
                                                        <span>Copy</span>
                                                    </>
                                                )}
                                            </Button>
                                        </div>

                                        {/* Mathematical Equation */}
                                        <div className="bg-slate-900/90 p-2.5 rounded border border-emerald-900/40 text-xs sm:text-sm text-emerald-300 font-semibold overflow-x-auto no-scrollbar">
                                            <span className="text-slate-400 text-xs block font-sans mb-0.5 font-normal">Formula Equation:</span>
                                            {sec.code.formula}
                                        </div>

                                        {/* Code Snippet */}
                                        <div className="relative">
                                            <pre className="p-3 bg-slate-900 rounded-lg border border-slate-800 text-[11px] sm:text-xs text-slate-200 overflow-x-auto leading-relaxed">
                                                <code>{sec.code.snippet}</code>
                                            </pre>
                                        </div>

                                        {/* Variable Dictionary */}
                                        {sec.code.variables && sec.code.variables.length > 0 && (
                                            <div className="space-y-1.5 pt-1">
                                                <span className="text-slate-400 text-xs font-sans font-bold block">
                                                    Variable Definitions &amp; Benchmarks:
                                                </span>
                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                                                    {sec.code.variables.map((v, i) => (
                                                        <div
                                                            key={i}
                                                            className="bg-slate-900/60 p-2 rounded border border-slate-800/80 flex flex-col justify-between"
                                                        >
                                                            <div>
                                                                <span className="text-cyan-300 font-bold">{v.name}</span>:
                                                                <span className="text-slate-300 ml-1 font-sans">{v.desc}</span>
                                                            </div>
                                                            {v.benchmark && (
                                                                <span className="text-amber-400/90 text-[10px] mt-1 font-sans">
                                                                    Baseline: {v.benchmark}
                                                                </span>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}

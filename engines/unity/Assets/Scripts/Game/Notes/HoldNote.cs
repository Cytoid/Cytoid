using System;
using System.Collections.Generic;
using UnityEngine;

public class HoldNote : Note
{
    public float HoldingStartTime { get; protected set; } = float.MaxValue;
    public float HeldDuration  { get; protected set; }
    public float HoldProgress { get; protected set; }
    public List<int> HoldingFingers { get; } = new List<int>(2);

    private bool playedHitSoundAtBegin;
    
    public bool IsHolding => HoldingFingers.Count > 0;

    protected override NoteRenderer CreateRenderer()
    {
        if (Game.Config.UseFlatNoteDesign) return new FlatHoldNoteRenderer(this);
        return Game.Config.UseClassicStyle
            ? (NoteRenderer) new ClassicHoldNoteRenderer(this)
            : throw new NotSupportedException();
    }

    public override void Collect()
    {
        if (IsCollected) return;
        
        HoldingStartTime = float.MaxValue;
        HeldDuration = default;
        HoldProgress = default;
        HoldingFingers.Clear();
        playedHitSoundAtBegin = false;
        base.Collect();
    }

    protected override void OnGameUpdate(Game _)
    {
        base.OnGameUpdate(_);
        if (IsHolding)
        {
            if (Game.Time >= Model.start_time + JudgmentOffset)
            {
                HeldDuration = Game.Time - Mathf.Max(Model.start_time + JudgmentOffset, HoldingStartTime);
            }
            else
            {
                HeldDuration = 0;
            }
            HoldProgress = Model.Duration > 1e-4f
                ? (Game.Time - (Model.start_time + JudgmentOffset)) / Model.Duration
                : (Game.Time >= Model.start_time + JudgmentOffset ? 1f : 0f);
            
            if (!playedHitSoundAtBegin && HoldProgress >= 0 && Context.Player.Settings.HoldHitSoundTiming.Let(it => it == HoldHitSoundTiming.Begin || it == HoldHitSoundTiming.Both))
            {
                playedHitSoundAtBegin = true;
                PlayHitSound();
            }

            // Already completed?
            if (Game.Time >= Model.end_time + JudgmentOffset)
            {
                HoldingFingers.Clear();
                if (Game.Time > Model.start_time + JudgmentOffset && Game.State.IsPlaying)
                {
                    Clear(IsAutoEnabled() ? NoteGrade.Perfect : CalculateGrade());
                }
            }
        }
        else
        {
            HoldProgress = 0;
        }
    }

    public override bool ShouldMiss()
    {
        return !IsHolding && base.ShouldMiss();
    }
    
    public override bool OnTouch(Vector2 screenPos)
    {
        // Hold start is owned by InputController (FingerDown / Update → UpdateFinger).
        // false keeps TryClear off the Down path; binding consumes the event there.
        return false;
    }

    public void UpdateFinger(int finger, bool isHolding)
    {
        var previouslyHolding = IsHolding;
        
        if (isHolding)
        {
            HoldingFingers.Add(finger);
            if (!previouslyHolding)
            {
                HoldingStartTime = Game.Time;
            }
        }
        else
        {
            HoldingFingers.Remove(finger);
        }

        if (HoldingFingers.Count == 0 && Game.Time > Model.start_time + JudgmentOffset)
        {
            if (Game.Time > Model.start_time + JudgmentOffset && Game.State.IsPlaying)
            {
                Clear(IsAutoEnabled() ? NoteGrade.Perfect : CalculateGrade());
            }
        }
    }

    public override NoteGrade CalculateGrade()
    {
        var grade = NoteGrade.Miss;
        if (HeldDuration > Model.Duration - 0.05f) grade = NoteGrade.Perfect;
        else if (HeldDuration > Model.Duration * 0.7f) grade = NoteGrade.Great;
        else if (HeldDuration > Model.Duration * 0.5f) grade = NoteGrade.Good;
        else if (HeldDuration > Model.Duration * 0.3f) grade = NoteGrade.Bad;

        if (Game.State.Mode == GameMode.Practice) return grade;

        var startGrade = NoteGrade.Perfect;
        var startWeight = 1f;
        var lateBy = HoldingStartTime - (Model.start_time + JudgmentOffset);
        if (HoldingStartTime != float.MaxValue && lateBy > 0)
        {
            if (lateBy >= 0.200f) startGrade = NoteGrade.Miss;
            else if (lateBy >= 0.150f) startGrade = NoteGrade.Bad;
            else if (lateBy >= 0.070f) startGrade = NoteGrade.Good;
            else if (lateBy > 0.040f)
            {
                startGrade = NoteGrade.Great;
                startWeight = 1f - (lateBy - 0.040f) / (0.070f - 0.040f);
            }
        }

        var finalGrade = startGrade < grade ? startGrade : grade;
        if (finalGrade == NoteGrade.Great)
        {
            var durationWeight = grade == NoteGrade.Great
                ? Mathf.InverseLerp(Model.Duration * 0.70f, Model.Duration - 0.050f, HeldDuration)
                : 1f;
            GreatGradeWeight = Mathf.Min(startWeight, durationWeight);
        }
        return finalGrade;
    }

    public override bool IsAutoEnabled()
    {
        return base.IsAutoEnabled() || Game.State.Mods.Contains(Mod.AutoHold);
    }
}
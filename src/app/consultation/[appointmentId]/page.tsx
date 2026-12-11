import Link from "next/link";
import { redirect } from "next/navigation";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import VideoConsultationRoom from "@/components/consultation/VideoConsultationRoom";
import { getSessionUser } from "@/lib/auth";
import { isVideoAppointmentType } from "@/lib/consultation";
import { prisma } from "@/lib/prisma";

function ConsultationStateCard({
  title,
  message,
  badge,
  tone = "rose",
  backHref,
  backLabel = "Back to Dashboard",
}: {
  title: string;
  message: string;
  badge: string;
  tone?: "rose" | "amber";
  backHref: string;
  backLabel?: string;
}) {
  const toneClasses =
    tone === "amber"
      ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
      : "border-rose-500/30 bg-rose-500/10 text-rose-300";

  return (
    <div className="min-h-screen bg-[#080D23] text-white">
      <Navbar />
      <main className="mx-auto max-w-2xl px-4 py-16 sm:px-6">
        <div className="rounded-3xl border border-white/10 bg-[#0E1733] p-8 text-center shadow-2xl">
          <span
            className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-wider ${toneClasses}`}
          >
            {badge}
          </span>
          <h1 className="mt-4 text-2xl font-extrabold text-white">{title}</h1>
          <p className="mt-3 text-sm leading-relaxed text-[#A2AEC3]">
            {message}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              href={backHref}
              className="rounded-xl bg-gradient-to-r from-[#16C9E8] via-[#398BF2] to-[#9560F5] px-6 py-2.5 text-sm font-bold text-white shadow-[0_8px_28px_rgba(57,139,242,.25)] transition hover:opacity-95"
            >
              {backLabel}
            </Link>
            <Link
              href="/find-a-doctor"
              className="rounded-xl border border-white/15 bg-white/5 px-6 py-2.5 text-sm font-bold text-[#CBD5E5] transition hover:bg-white/10 hover:text-white"
            >
              Find a Doctor
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}

export default async function ConsultationPage({
  params,
}: {
  params: Promise<{ appointmentId: string }>;
}) {
  const { appointmentId } = await params;

  const user = await getSessionUser();
  if (!user) {
    redirect(`/login?callbackUrl=${encodeURIComponent(`/consultation/${appointmentId}`)}`);
  }

  const dashboardHref =
    user.role === "Doctor"
      ? "/dashboard/doctor"
      : user.role === "Admin"
        ? "/dashboard/admin"
        : "/dashboard/patient";

  if (!["Doctor", "Patient"].includes(user.role)) {
    return (
      <ConsultationStateCard
        badge="Access Restricted"
        title="Consultation Access Restricted"
        message="Only the assigned doctor or patient for an appointment can join a live video consultation."
        backHref={dashboardHref}
      />
    );
  }

  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      doctor: {
        include: {
          user: { select: { id: true, name: true } },
        },
      },
      patient: {
        include: {
          user: { select: { id: true, name: true } },
        },
      },
    },
  });

  if (!appointment) {
    return (
      <ConsultationStateCard
        badge="Not Found"
        title="Appointment Not Found"
        message="We could not find a consultation matching this link. It may have been removed or the URL is incorrect."
        backHref={dashboardHref}
      />
    );
  }

  const isDoctor =
    user.role === "Doctor" && appointment.doctor?.userId === user.id;
  const isPatient =
    user.role === "Patient" && appointment.patient?.userId === user.id;

  if (!isDoctor && !isPatient) {
    return (
      <ConsultationStateCard
        badge="Unauthorized"
        title="Unauthorized Access"
        message="You are not authorized to join this video consultation. Only the assigned doctor and patient can access this room."
        backHref={dashboardHref}
      />
    );
  }

  if (!isVideoAppointmentType(appointment.appointmentType)) {
    return (
      <ConsultationStateCard
        badge={appointment.appointmentType}
        tone="amber"
        title="Not a Video Consultation"
        message={`This appointment is scheduled as "${appointment.appointmentType}". Video call rooms are only available for Video Consultation and Online Consultation appointments.`}
        backHref={dashboardHref}
      />
    );
  }

  if (appointment.status !== "CONFIRMED") {
    return (
      <ConsultationStateCard
        badge={`Status: ${appointment.status}`}
        tone="amber"
        title="Appointment Not Confirmed"
        message={`This consultation is currently ${appointment.status}. Only CONFIRMED video appointments can join a live video call.`}
        backHref={dashboardHref}
      />
    );
  }

  const otherParticipantName = isDoctor
    ? appointment.patient?.user?.name || appointment.patientName
    : appointment.doctor?.user?.name
      ? `Dr. ${appointment.doctor.user.name}`
      : "Assigned Doctor";

  return (
    <div className="min-h-screen bg-[#080D23] text-white">
      <Navbar />
      <main>
        <VideoConsultationRoom
          appointmentId={appointment.id}
          appointmentType={appointment.appointmentType}
          scheduledDate={appointment.scheduledDate}
          scheduledTime={appointment.scheduledTime}
          currentUserName={user.name}
          currentUserRole={isDoctor ? "Doctor" : "Patient"}
          otherParticipantName={otherParticipantName}
          otherParticipantRole={isDoctor ? "Patient" : "Doctor"}
          doctorSpecialization={
            appointment.doctor?.specialization || "Telemedicine Consultation"
          }
          dashboardHref={dashboardHref}
        />
      </main>
      <Footer />
    </div>
  );
}

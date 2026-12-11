export const VIDEO_APPOINTMENT_TYPES = [
  "Video Consultation",
  "Online Consultation",
] as const;

export function isVideoAppointmentType(appointmentType: string): boolean {
  return (VIDEO_APPOINTMENT_TYPES as readonly string[]).includes(
    appointmentType
  );
}

export function isVideoCallEligible(appointment: {
  status: string;
  appointmentType: string;
}): boolean {
  return (
    appointment.status === "CONFIRMED" &&
    isVideoAppointmentType(appointment.appointmentType)
  );
}
